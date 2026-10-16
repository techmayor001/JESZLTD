const express = require("express");
const router = express.Router();

const Loan = require("../../models/Loan");
const User = require("../../models/User");
const Role = require("../../models/Role");
const Approval = require("../../models/Approval");
const { AdminActionLog } = require("../../models/ReportSchemas");
// ROUTES IMPORT ENDS 




// HANDLING APPROVAL OF ACCESS TO ADMIN DASHBOARD - MIDDLEWARE ------------- TECHMAYOR COMPANY LIMITED 
function ensureAdmin(requiredPermission = null) {
  return (req, res, next) => {

    // Helper: decide response type automatically
    const deny = (reason, status = 403) => {
      const wantsJSON =
        req.xhr ||                              // ajax (older)
        req.headers.accept?.includes("json") || // fetch / api
        req.headers["content-type"] === "application/json";

      if (wantsJSON) {
        return res.status(status).json({
          success: false,
          reason
        });
      }

      return res.status(status).render("auth/forbidden", {
        reason,
        user: req.user
      });
    };

    // ✅ Not authenticated
    if (!req.isAuthenticated()) {
      const wantsJSON =
        req.xhr ||
        req.headers.accept?.includes("json");

      if (wantsJSON) {
        return res.status(401).json({
          success: false,
          message: "Authentication required"
        });
      }

      return res.redirect(
        `/login?redirect=${encodeURIComponent(req.originalUrl)}`
      );
    }

    // ✅ No role
    if (!req.user.role) {
      return deny("norole");
    }

    // ✅ Role inactive
    if (!req.user.role.isActive) {
      return deny("inactive");
    }

    // ❌ Block members completely
    if (req.user.role.name === "member") {
      return deny("member");
    }

    // ✅ Permission check
    if (requiredPermission) {
      const hasPermission = req.user.role.permissions?.some(
        perm => perm.name === requiredPermission
      );

      if (!hasPermission) {
        return deny("permission");
      }
    }

    return next();
  };
}
// ENDS HERE

// ─── Helper ───────────────────────────────────────────────────────────────────
function computeDueDate(startDate, duration, durationUnit = "months") {
  const due = new Date(startDate);
  switch (durationUnit) {
    case "minutes": due.setMinutes(due.getMinutes() + Number(duration)); break;
    case "hours":   due.setHours(due.getHours()     + Number(duration)); break;
    case "days":    due.setDate(due.getDate()        + Number(duration)); break;
    case "weeks":   due.setDate(due.getDate()        + Number(duration) * 7); break;
    case "months":
    default:        due.setDate(due.getDate()        + Number(duration) * 30); break; // ← 30-day months, not calendar months
  }
  return due;
}




router.post("/api/loans/:loanId/request-rollover", ensureAdmin("approve_loans"), async (req, res) => {
  try {
    const { loanId } = req.params;
    const { approverIds } = req.body;

    if (!Array.isArray(approverIds) || approverIds.length !== 2) {
      return res.status(400).json({ message: "Select exactly two approvers." });
    }

    const uniqueIds = [...new Set(approverIds.map(String))];
    if (uniqueIds.length !== 2) {
      return res.status(400).json({ message: "Approvers must be two different admins." });
    }
    if (uniqueIds.includes(String(req.user._id))) {
      return res.status(400).json({ message: "You cannot approve your own rollover request." });
    }

    const loan = await Loan.findById(loanId).populate("user", "firstName lastName rolloverBlocked");
    if (!loan) return res.status(404).json({ message: "Loan not found." });

    if (!["approved", "overdue"].includes(loan.status)) {
      return res.status(400).json({ message: "Only approved or overdue loans can be rolled over." });
    }
    if (loan.user && loan.user.rolloverBlocked) {
      return res.status(403).json({
        message: `Rollover is blocked for ${loan.user.firstName} ${loan.user.lastName}.`
      });
    }

    // ── Block duplicate pending requests on the same loan ──
    const existingPending = await Approval.findOne({
      resourceType: "Loan",
      resourceId:   loan._id,
      status:       "pending"
    });
    if (existingPending) {
      return res.status(400).json({ message: "A rollover request for this loan is already pending approval." });
    }

    // ── Validate approvers are real, active, non-member admins ──
    const approverUsers = await User.find({ _id: { $in: uniqueIds } }).populate("role", "name isActive");
    if (approverUsers.length !== 2) {
      return res.status(400).json({ message: "One or more selected approvers could not be found." });
    }
    for (const u of approverUsers) {
      if (!u.role || !u.role.isActive || u.role.name === "member") {
        return res.status(400).json({ message: `${u.firstName} ${u.lastName} is not an eligible approver.` });
      }
    }

    const approval = await Approval.create({
      resourceType: "Loan",
      resourceId:   loan._id,
      initiatedBy:  req.user._id,
      approvers:    uniqueIds.map(id => ({ user: id, status: "pending" })),
      status:       "pending"
    });

    return res.status(201).json({
      message: "Rollover request submitted. It will apply once both selected admins approve it.",
      approval
    });
  } catch (err) {
    console.error("Error creating rollover approval request:", err);
    return res.status(500).json({ message: "Server error while creating rollover request." });
  }
});

router.get("/api/admin/eligible-approvers", ensureAdmin("approve_loans"), async (req, res) => {
  try {
    const roles = await Role.find({ isActive: true, name: { $ne: "member" } }).select("_id");
    const admins = await User.find({
      role: { $in: roles.map(r => r._id) },
      _id:  { $ne: req.user._id }
    }).select("firstName lastName email");
    res.json({ admins });
  } catch (err) {
    console.error("Error fetching eligible approvers:", err);
    res.status(500).json({ message: "Failed to load approvers." });
  }
});

router.get("/api/loans/:loanId/rollover-approval-status", ensureAdmin("view_loans"), async (req, res) => {
  try {
    const approval = await Approval.findOne({
      resourceType: "Loan",
      resourceId:   req.params.loanId,
      status:       "pending"
    })
      .populate("approvers.user", "firstName lastName")
      .populate("initiatedBy", "firstName lastName");
    res.json({ approval: approval || null });
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch approval status." });
  }
});


async function executeApprovedResource(approval) {
  if (approval.resourceType === "Loan") {
    return performAdminInitiatedRollover(approval.resourceId, approval.initiatedBy);
  }
  throw new Error(`No execution handler for resourceType "${approval.resourceType}".`);
}

router.post("/admin/approvals/:id/approve", ensureAdmin("approve_loans"), async (req, res) => {
  try {
    const approval = await Approval.findById(req.params.id);
    if (!approval) return res.status(404).json({ success: false, message: "Approval request not found." });
    if (approval.status !== "pending") {
      return res.status(400).json({ success: false, message: `This request has already been ${approval.status}.` });
    }

    const myEntry = approval.approvers.find(a => String(a.user) === String(req.user._id));
    if (!myEntry) return res.status(403).json({ success: false, message: "You are not an approver on this request." });
    if (myEntry.status !== "pending") {
      return res.status(400).json({ success: false, message: `You already ${myEntry.status} this request.` });
    }

    myEntry.status      = "approved";
    myEntry.respondedAt = new Date();

    const allApproved = approval.approvers.every(a => a.status === "approved");
    if (!allApproved) {
      await approval.save();
      return res.json({ success: true, message: "Your approval was recorded. Waiting on the other approver.", approval });
    }

    // ── Everyone has approved — execute now ──
    let result;
    try {
      result = await executeApprovedResource(approval);
    } catch (execErr) {
      approval.status = "rejected";
      await approval.save();
      return res.status(400).json({ success: false, message: `Could not apply request: ${execErr.message}` });
    }

    approval.status = "approved";
    await approval.save();

    await AdminActionLog.create({
      admin:       req.user._id,
      adminRole:   req.user.role?.name || "admin",
      actionType:  "loan_rollover_approved",
      targetModel: approval.resourceType,
      targetId:    approval.resourceId,
      description: `Dual-admin approval completed for ${approval.resourceType} ${approval.resourceId}`,
      ipAddress:   req.ip,
      userAgent:   req.headers["user-agent"],
      status:      "success",
      meta: { approvalId: approval._id, ...result }
    });

    return res.json({
      success: true,
      message: "Both approvers signed off — request applied.",
      approval,
      result
    });
  } catch (err) {
    console.error("Approve approval error:", err);
    return res.status(500).json({ success: false, message: "Server error while approving request." });
  }
});

router.post("/admin/approvals/:id/reject", ensureAdmin("approve_loans"), async (req, res) => {
  try {
    const approval = await Approval.findById(req.params.id);
    if (!approval) return res.status(404).json({ success: false, message: "Approval request not found." });
    if (approval.status !== "pending") {
      return res.status(400).json({ success: false, message: `This request has already been ${approval.status}.` });
    }

    const myEntry = approval.approvers.find(a => String(a.user) === String(req.user._id));
    if (!myEntry) return res.status(403).json({ success: false, message: "You are not an approver on this request." });
    if (myEntry.status !== "pending") {
      return res.status(400).json({ success: false, message: `You already ${myEntry.status} this request.` });
    }

    myEntry.status      = "rejected";
    myEntry.respondedAt = new Date();
    approval.status      = "rejected";
    await approval.save();

    await AdminActionLog.create({
      admin:       req.user._id,
      adminRole:   req.user.role?.name || "admin",
      actionType:  "loan_rollover_reject",
      targetModel: approval.resourceType,
      targetId:    approval.resourceId,
      description: `Rejected approval request for ${approval.resourceType} ${approval.resourceId}`,
      ipAddress:   req.ip,
      userAgent:   req.headers["user-agent"],
      status:      "success",
      meta: { approvalId: approval._id, reason: req.body?.reason || null }
    });

    return res.json({ success: true, message: "Request rejected.", approval });
  } catch (err) {
    console.error("Reject approval error:", err);
    return res.status(500).json({ success: false, message: "Server error while rejecting request." });
  }
});

async function performAdminInitiatedRollover(loanId, initiatedBy) {
  const loan = await Loan.findById(loanId).populate("duration");
  if (!loan) throw new Error("Loan not found.");

  if (!["approved", "overdue"].includes(loan.status)) {
    throw new Error("Loan is no longer eligible for rollover.");
  }

  // Re-check the block — could have been toggled after the request was made
  if (loan.user) {
    const borrower = await User.findById(loan.user).select("rolloverBlocked firstName lastName");
    if (borrower?.rolloverBlocked) {
      throw new Error(`Rollover is blocked for ${borrower.firstName} ${borrower.lastName}.`);
    }
  }

  const durationValue      = loan.duration?.duration     ?? loan.externalDuration ?? 1;
  const durationUnit       = loan.duration?.durationUnit ?? "months";
  const rolloverPercentage = loan.rolloverPercentage ?? loan.duration?.rolloverPercentage ?? 0;

  // Recomputed fresh, not taken from whatever the modal previewed at request time
  const currentBalance = loan.outstandingBalance || loan.totalRepay;
  const rolloverFee    = parseFloat(((currentBalance * rolloverPercentage) / 100).toFixed(2));
  const newBalance     = parseFloat((currentBalance + rolloverFee).toFixed(2));
  const newDueDate     = computeDueDate(new Date(), durationValue, durationUnit);

  loan.outstandingBalance = newBalance;
  loan.totalPenalty       = parseFloat(((loan.totalPenalty || 0) + rolloverFee).toFixed(2));
  loan.status              = "approved";
  loan.dueDate              = newDueDate;
  loan.rolloverCount        = (loan.rolloverCount || 0) + 1;
  loan.updatedAt            = new Date();

  loan.rolloverHistory.push({
    rolledOverAt:  new Date(),
    rolloverFee,
    balanceBefore: currentBalance,
    balanceAfter:  newBalance,
    newDueDate,
    processedBy: initiatedBy, // whoever initiated the request, not the final approver
  });

  await loan.save();

  return { rolloverFee, newBalance, newDueDate, rolloverCount: loan.rolloverCount };
}

router.get(
  "/admin/approvals",
  ensureAdmin("view_approvals"),
  async (req, res) => {
    try {
      const userId = req.user._id;

      // Requests where THIS admin is an assigned approver and hasn't voted yet
      // (their own sub-document status is still "pending").
      const pendingApprovals = await Approval.find({
        status: "pending",
        approvers: { $elemMatch: { user: userId, status: "pending" } },
      })
        .populate("initiatedBy", "firstName lastName email membershipID")
        .populate("approvers.user", "firstName lastName email")
        .sort({ createdAt: -1 });

      // Requests this admin has already voted on (approved or rejected),
      // regardless of the overall request's current status.
      const actedApprovals = await Approval.find({
        approvers: { $elemMatch: { user: userId, status: { $ne: "pending" } } },
      })
        .populate("initiatedBy", "firstName lastName email membershipID")
        .populate("approvers.user", "firstName lastName email")
        .sort({ updatedAt: -1 })
        .limit(20);

      res.render("dashboard/admin/approvals", {
        admin: req.user,
        pendingApprovals,
        actedApprovals,
      });
    } catch (err) {
      console.error("Approvals page error:", err);
      res.status(500).send("Internal Server Error");
    }
  }
);

router.get("/admin/approvals/:id/resource-preview", ensureAdmin("view_approvals"), async (req, res) => {
  try {
    const approval = await Approval.findById(req.params.id);
    if (!approval) return res.status(404).json({ message: "Approval request not found." });

    switch (approval.resourceType) {
      case "Loan": {
        const loan = await Loan.findById(approval.resourceId)
          .populate("duration")
          .populate("user", "firstName lastName membershipID rolloverBlocked");
        if (!loan) return res.status(404).json({ message: "Loan no longer exists." });

        const isInt = !!loan.user;
        const borrowerName = isInt
          ? `${loan.user.firstName} ${loan.user.lastName}`
          : (loan.external?.borrowerName || "External Borrower");

        const currentBalance = loan.outstandingBalance || loan.totalRepay || 0;
        const rolloverPct    = loan.rolloverPercentage || 0;
        const rolloverFee    = parseFloat(((currentBalance * rolloverPct) / 100).toFixed(2));
        const newBalance     = parseFloat((currentBalance + rolloverFee).toFixed(2));

        const durationValue = loan.duration?.duration     ?? loan.externalDuration ?? 1;
        const durationUnit  = loan.duration?.durationUnit ?? "months";
        const newDueDate    = computeDueDate(new Date(), durationValue, durationUnit);

        return res.json({
          resourceType: "Loan",
          borrowerName,
          borrowerId: isInt ? loan.user.membershipID : null,
          loanStatus: loan.status,
          currentBalance,
          rolloverPercentage: rolloverPct,
          estimatedFee: rolloverFee,
          estimatedNewBalance: newBalance,
          estimatedNewDueDate: newDueDate,
          rolloverCount: loan.rolloverCount || 0,
          rolloverBlocked: isInt ? !!loan.user.rolloverBlocked : false,
          note: "Figures are estimates as of now — the final amount is recalculated at execution time and may differ if the balance changes before both approvers sign off.",
        });
      }

      default:
        return res.json({ resourceType: approval.resourceType, note: "No preview available for this resource type." });
    }
  } catch (error) {
    console.error("Error building resource preview:", error);
    return res.status(500).json({ message: "Server error while building preview." });
  }
});

module.exports = router;