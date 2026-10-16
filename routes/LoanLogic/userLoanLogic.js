const express = require("express");
const router = express.Router();
const mongoose = require("mongoose");

const Loan = require("../../models/Loan");
const LoanSettings = require("../../models/LoanSettings");
const User = require("../../models/User");
const Settings = require("../../models/Settings");
const Payment = require("../../models/Payment");
const Transaction = require("../../models/Transaction");
const CompanyLedger = require("../../models/CompanyLedger");
const CompanyAccount = require("../../models/companyRoiSchema");
const Role = require("../../models/Role");
const Account = require("../../models/Account");
const Withdrawal = require("../../models/Withdrawal");
const {
  computeRolloverWindow,
  rolloverClosedMessage,
} = require("../../utils/rolloverWindow");

const { sendAdminLoanRequestAlert, sendAdminRolloverRequestAlert } = require("../../utils/loanAdmin");
const { computeDueDate } = require("../../utils/loanTime");

function daysUntil(due, from = new Date()) {
  const day = d => {
    const [y, m, dd] = new Date(d)
      .toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" })
      .split("-").map(Number);
    return Date.UTC(y, m - 1, dd);
  };
  return Math.round((day(due) - day(from)) / 86400000);
}

// LOAN ROUTE 
router.get("/cds-cooperative/loan", async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect("/login");

  try {
    const user = await User.findById(req.user._id)
      .populate({
        path: "account",
        populate: { path: "accountType", model: "MemberType" }
      })
      .populate("guarantorRequests");

    if (!user) return res.redirect("/login");

    // Merge role from req.user (already populated by Passport)
    user.role = req.user.role;

    const users = await User.find({});

    const loanSettings = await LoanSettings.find({ status: "active" })
      .sort({ loanName: 1 })
      .lean();

    const activeLoan = await Loan.findOne({
      user: user._id,
      status: { $in: ["pending", "approved", "overdue"] }
    })
      .populate({ path: "duration", model: "LoanSettings" })
      .populate({
        path: "guarantors.guarantor",
        model: "User",
        select: "firstName lastName membershipID"
      })
      .lean();

    let dueDate      = null;
    let daysUntilDue = null;

    if (activeLoan) {
      if (activeLoan.dueDate) {
        dueDate = new Date(activeLoan.dueDate);
      } else if (activeLoan.duration) {
        dueDate = computeDueDate(
          activeLoan.createdAt,
          activeLoan.duration.duration,
          activeLoan.duration.durationUnit || "months"
        );
      }
      if (dueDate) daysUntilDue = Math.max(0, daysUntil(dueDate));
    }

    const interestRate = user.account?.accountType?.interestRate || 0;

    const today = new Date();
    const monthsSinceJoin = Math.floor(
      (today - user.createdAt) / (1000 * 60 * 60 * 24 * 30)
    );

    const settings       = await Settings.getSettings();
    const companyAccount = settings.companyAccount || {};

    const pendingGuarantorCount = user.guarantorRequests
      ? user.guarantorRequests.filter(r => r.status === "pending").length
      : 0;

    let rolloverPending = false;
    if (activeLoan) {
      const pendingRollover = await Payment.findOne({
        loanId: activeLoan._id,
        type:   "rollover_request",
        status: { $in: ["pending", "approved", "success"] }
      }).lean();
      rolloverPending = !!pendingRollover;
    }

    // ── Rollover window (locks the button until 3 days before due date) ──
    const rolloverWindow = activeLoan ? computeRolloverWindow(activeLoan, settings) : null;

    // ── Fetch chairman's official signature, same as admin loan offer letter ──
    const chairmanRole = await Role.findOne({ name: /^chairman$/i }).select("_id");
    const chairman = chairmanRole
      ? await User.findOne({ role: chairmanRole._id }).select("firstName lastName officialSignature")
      : null;

    res.render("dashboard/user/loan", {
      user,
      users,
      loan: activeLoan,
      interestRate,
      monthsSinceJoin,
      loanSettings,
      dueDate,
      daysUntilDue,
      companyAccount,
      pendingGuarantorCount,
      rolloverPending,
      rolloverWindow,
      chairman,
    });

  } catch (err) {
    console.error("Loan page error:", err);
    res.redirect("/cds-cooperative/dashboard");
  }
});



// LOAN APPLICATION ROUTE
router.post("/club-de-star-cooperative/apply-loan", async (req, res) => {
  if (!req.isAuthenticated()) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  try {
    let { amount, duration, guarantor1, guarantor2, agreeTerms } = req.body;
    amount = Number(amount);

    if (!agreeTerms) {
      return res.status(400).json({ message: "You must agree to the loan terms." });
    }
    if (guarantor1 === guarantor2) {
      return res.status(400).json({ message: "You cannot select the same guarantor twice." });
    }
    if (isNaN(amount) || amount <= 0) {
      return res.status(400).json({ message: "Invalid loan amount." });
    }

    const user = await User.findById(req.user._id)
      .populate({
        path: "account",
        populate: { path: "accountType" } // MemberType
      });

    if (!user?.account?.accountType) {
      return res.status(400).json({ message: "User account type not set." });
    }

    // Prevent multiple active loans
    const existingLoan = await Loan.findOne({
      user: user._id,
      status: { $in: ["pending", "approved"] }
    });
    if (existingLoan) {
      return res.status(400).json({ message: "You already have an active or pending loan." });
    }

    // Get loan duration settings
    const loanSetting = await LoanSettings.findById(duration);
    if (!loanSetting) return res.status(400).json({ message: "Invalid loan duration selected." });

    const durationValue = Number(loanSetting.duration);
    const durationUnit = loanSetting.durationUnit || "months";
    if (isNaN(durationValue) || durationValue <= 0) {
      return res.status(400).json({ message: "Invalid loan duration value." });
    }

    // ── Interest Calculation ─────────────────────────────────────────
    const interestRate = Number(user.account.accountType.interestRate); // %
    const interestAmount = amount * (interestRate / 100) * durationValue;
    const totalRepay = Math.round(amount + interestAmount);

    // Create loan with interest stored and outstandingBalance initialized
    const loan = await Loan.create({
      user: user._id,
      amount,
      interestRate,
      interestAmount,
      totalRepay,
      outstandingBalance: totalRepay,
      duration,
      status: "pending",
      guarantors: [
        { guarantor: guarantor1 },
        { guarantor: guarantor2 }
      ]
    });

    // Create guarantor requests
    const guarantorDocs = await Promise.all([guarantor1, guarantor2].map(async gid => {
      const gUser = await User.findById(gid);
      if (!gUser) return null;
      gUser.guarantorRequests.push({
        borrower: user._id,
        loan: loan._id,
        amount
      });
      gUser.guarantorRequestStats.totalReceived += 1;
      await gUser.save();
      return gUser;
    }));

    // ── Notify admin inbox (never blocks the request) ──
    try {
      await sendAdminLoanRequestAlert({
        memberName:     `${user.firstName} ${user.lastName}`,
        membershipID:   user.membershipID,
        memberEmail:    user.email,
        amount,
        interestRate,
        interestAmount,
        totalRepay,
        durationLabel:  `${loanSetting.loanName || "Loan"} — ${durationValue} ${durationUnit}`,
        guarantorNames: guarantorDocs.filter(Boolean).map(g => `${g.firstName} ${g.lastName} (${g.membershipID || "N/A"})`),
        loanId:         loan._id,
        reviewUrl:      `${process.env.BASE_URL}/admin/manage-loan`,
      });
    } catch (mailErr) {
      console.error("Admin loan request alert failed:", mailErr);
    }

    return res.status(200).json({
      message: "Loan application submitted successfully.",
      amount,
      interestAmount,
      interestRate,
      totalRepay,
      durationValue,
      durationUnit
    });

  } catch (error) {
    console.error("Loan application error:", error);
    return res.status(500).json({
      message: "An error occurred while submitting the loan application."
    });
  }
});

// LOAN ROLLOVER ROUTES
// ═════════════════════════════════════════════════════════════════════════════
// GET /club-de-star-cooperative/rollover-status


function getRolloverTerms(loan, payPenalty) {
  const rolloverPct   = loan.duration?.rolloverPercentage ?? loan.rolloverPercentage ?? 0;
  const durationValue = Number(loan.duration?.duration ?? loan.externalDuration ?? 1);

  const alreadyRolledOver  = (loan.rolloverCount || 0) > 0;
  const baseRate           = Number.isFinite(loan.interestRate) ? loan.interestRate : 0;
  const rolloverPctApplied = alreadyRolledOver ? 0 : rolloverPct;      // +% once only
  const newInterestRate    = parseFloat((baseRate + rolloverPctApplied).toFixed(4));

  const penalty      = loan.totalPenalty || 0;
  const newPrincipal = payPenalty
    ? loan.amount
    : parseFloat((loan.amount + penalty).toFixed(2));                  // unpaid penalty joins principal

  const newInterestAmount = parseFloat((newPrincipal * (newInterestRate / 100) * durationValue).toFixed(2));
  const newTotalRepay     = parseFloat((newPrincipal + newInterestAmount).toFixed(2));

  // Interest the member must pay now (the old interest being cleared)
  const interestDue = Math.round(
    loan.interestAmount ?? loan.amount * (baseRate / 100) * durationValue
  );

  return {
    baseRate, newInterestRate, rolloverPctApplied, alreadyRolledOver,
    penalty, interestDue, newPrincipal, newInterestAmount, newTotalRepay
  };
}

router.get("/club-de-star-cooperative/rollover-status", async (req, res) => {
  if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });

  try {
    const loan = await Loan.findOne({
      user:   req.user._id,
      status: { $in: ["approved", "overdue"] }
    }).populate("duration");

    if (!loan) return res.status(404).json({ message: "No active loan found." });

    // ── Admin-controlled rollover window ──
    const settings = await Settings.getSettings();
    const win = computeRolloverWindow(loan, settings);
    if (!win.open) {
      return res.status(403).json({ status: false, message: rolloverClosedMessage(win) });
    }

    const existingRollover = await Payment.findOne({
      loanId: loan._id,
      type:   "rollover_request",
      status: { $in: ["pending", "approved", "success"] }
    });

    const companyAccount = await CompanyAccount.findOne({ status: "active" });

    // Same logic the rollover-request route uses
    const keep = getRolloverTerms(loan, false); // penalty carries into the new principal
    const paid = getRolloverTerms(loan, true);  // member pays the penalty now

    const preview = (t) => ({
      newBase:           t.newPrincipal,
      newInterestAmount: t.newInterestAmount,
      newTotalRepay:     t.newTotalRepay,
    });

    return res.json({
      loanId:             loan._id,
      rolloverPending:    !!existingRollover,
      loanName:           loan.duration?.loanName || "Current Loan",

      principalAmount:    loan.amount,
      interestOwed:       keep.interestDue,       // what the member must pay now
      totalPenalty:       keep.penalty,
      outstandingBalance: loan.outstandingBalance || loan.totalRepay,

      memberInterestRate: keep.baseRate,          // the loan's current rate
      rolloverPct:        keep.rolloverPctApplied, // 0 if already rolled over once
      newInterestRate:    keep.newInterestRate,
      alreadyRolledOver:  keep.alreadyRolledOver,

      previewKeepPenalty: preview(keep),          // checkbox unticked
      previewPayPenalty:  preview(paid),          // checkbox ticked

      window: {
        opensAt:  win.opensAt,
        closesAt: win.closesAt,
      },
      companyAccount,
    });
  } catch (err) {
    console.error("Rollover status error:", err);
    return res.status(500).json({ message: "Server error." });
  }
});
// ═════════════════════════════════════════════════════════════════════════════
// GET /club-de-star-cooperative/rollover-status
router.post("/club-de-star-cooperative/rollover-request", async (req, res) => {
  if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });

  try {
    const { loanId, payerName, payPenalty, paymentMethod, paystackRef } = req.body;
    if (!loanId) return res.status(400).json({ message: "Loan ID is required." });

    const loan = await Loan.findOne({
      _id: loanId, user: req.user._id, status: { $in: ["approved", "overdue"] }
    }).populate("duration");
    if (!loan) return res.status(404).json({ message: "Loan not found or not active." });

    // ── Rollover window: only open within 3 days of the due date ──
    const settings = await Settings.getSettings();
    const win = computeRolloverWindow(loan, settings);
    if (!win.open) {
      return res.status(403).json({ status: false, message: rolloverClosedMessage(win) });
    }

    const user = await User.findById(req.user._id).select("rolloverBlocked");
    if (user?.rolloverBlocked)
      return res.status(403).json({ message: "Rollover is blocked on your account. Contact admin." });

    const existingRollover = await Payment.findOne({
      loanId: loan._id, type: "rollover_request",
      status: { $in: ["pending", "approved", "success"] }
    });
    if (existingRollover) {
      return res.status(400).json({
        message: existingRollover.status === "approved"
          ? "This loan has already been rolled over."
          : "A rollover request is already pending admin approval."
      });
    }

    const wantsPenalty = !!payPenalty;
    const t = getRolloverTerms(loan, wantsPenalty);

    // Amounts come from the server, never from the client
    const parsedInterest = t.interestDue;
    const parsedPenalty  = wantsPenalty ? Math.round(t.penalty) : 0;
    const totalPaid      = parsedInterest + parsedPenalty;
    if (parsedInterest <= 0) return res.status(400).json({ message: "Invalid interest amount." });

    const isPaystack = paymentMethod === "paystack" && !!paystackRef;
    // TODO: verify paystackRef with Paystack before trusting it
    const reference = isPaystack
      ? paystackRef
      : `ROLLOVER-${Date.now()}-${Math.floor(Math.random() * 100000)}`;

    await Payment.create({
      user: req.user._id, email: req.user.email,
      loan: loan._id, loanId: loan._id,
      amount: totalPaid, reference,
      type: "rollover_request", paymentType: "rollover_request",
      payeeName: payerName?.trim() || null,
      status: isPaystack ? "success" : "pending",
      meta: {
        interestPaid:         parsedInterest,
        penaltyPaid:          parsedPenalty,
        payPenalty:           wantsPenalty,
        paymentMethod:        paymentMethod || "manual",
        newInterestRate:      t.newInterestRate,
        newTotalRepay:        t.newTotalRepay,
        newBase:              t.newPrincipal,
        newInterestAmt:       t.newInterestAmount,
        principalAtRequest:   loan.amount,
        outstandingAtRequest: loan.outstandingBalance || loan.totalRepay,
      }
    });

    await Transaction.create({
      user: req.user._id, type: "loan_payment", amount: totalPaid, reference,
      description: `Loan rollover payment — interest: ₦${parsedInterest.toLocaleString()}` +
                   `${parsedPenalty > 0 ? `, penalty: ₦${parsedPenalty.toLocaleString()}` : ""}` +
                   ` (${isPaystack ? "Paystack" : "Pending admin approval"})`,
      method: isPaystack ? "Paystack" : "Manual",
      status: isPaystack ? "successful" : "pending"
    });

        // ── Notify admin inbox (never blocks the request) ──
    try {
      await sendAdminRolloverRequestAlert({
        memberName:      `${req.user.firstName} ${req.user.lastName}`,
        membershipID:    req.user.membershipID,
        memberEmail:     req.user.email,
        loanId:          loan._id,
        principal:       loan.amount,
        outstanding:     loan.outstandingBalance || loan.totalRepay,
        interestPaid:    parsedInterest,
        penaltyPaid:     parsedPenalty,
        totalPaid,
        paymentMethod:   isPaystack ? "Paystack" : "Manual transfer",
        payerName:       payerName?.trim() || null,
        reference,
        newInterestRate: t.newInterestRate,
        newTotalRepay:   t.newTotalRepay,
        reviewUrl:       `${process.env.BASE_URL}/admin/loan-payments`,
      });
    } catch (mailErr) {
      console.error("Admin rollover alert failed:", mailErr);
    }

    return res.status(200).json({
      status: true,
      message: isPaystack
        ? "Rollover payment confirmed. Admin will complete your rollover shortly."
        : "Rollover request submitted. Admin will complete your rollover once payment is confirmed.",
      reference,
      summary: {
        interestPaid: parsedInterest, penaltyPaid: parsedPenalty, totalPaid,
        newInterestAmt: t.newInterestAmount, newTotalRepay: t.newTotalRepay,
        newBase: t.newPrincipal, newInterestRate: t.newInterestRate,
      }
    });
  } catch (err) {
    console.error("Rollover request error:", err);
    return res.status(500).json({ message: "Server error." });
  }
});


router.get("/api/user/loans/active", async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect("/login");

  try {
    const loans = await Loan.find({
      user: req.user._id,
      status: { $in: ["approved", "overdue"] }   // include overdue loans too
    }).select(
      "_id " +
      "amount " +            // original borrowed amount
      "totalRepay " +        // principal + agreed interest (no penalties)
      "outstandingBalance " + // live balance = totalRepay + accumulated penalties
      "totalPenalty " +      // total penalty charged so far
      "penaltyPercentage " + // daily penalty rate (e.g. 0.5 = 0.5 %/day)
      "penaltyHistory " +    // array of penalty entries (optional, for audit)
      "dueDate " +           // repayment due date
      "status"               // "approved" | "overdue" — used by frontend
    );

    res.json(loans);
  } catch (err) {
    console.error("Error fetching active loans:", err);
    res.status(500).json({ message: "Failed to fetch loans" });
  }
});

// GUARANTOR REQUEST ROUTE 
router.get("/cds-cooperative/guarantorRequest", async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect("/login");

  try {
    // Fetch user and populate guarantorRequests → include borrower info
    const user = await User.findById(req.user._id)
      .populate({
        path: "guarantorRequests.borrower",
        select: "firstName lastName email phone membershipID",
      })
      .exec();

    if (!user) return res.redirect("/login");

    // Separate requests by status if needed (optional)
    const pendingRequests = user.guarantorRequests.filter(r => r.status === "pending");
    const acceptedRequests = user.guarantorRequests.filter(r => r.status === "accepted");
    const declinedRequests = user.guarantorRequests.filter(r => r.status === "declined");

    // Send all relevant info to frontend
    res.render("dashboard/user/guarantorRequest", {
      user,
      pendingRequests,
      acceptedRequests,
      declinedRequests,
      stats: user.guarantorRequestStats || {
        totalReceived: 0,
        totalAccepted: 0,
        totalDeclined: 0,
        totalAmountApproved: 0,
      },
    });

  } catch (err) {
    console.error("Guarantor Request page error reads:", err);
    res.redirect("/club-de-star-cooperative/dashboard");
  }
});

// POST: Approve guarantor request
router.post('/club-de-star-cooperative/guarantorRequest/approve', async (req, res) => {
    if (!req.isAuthenticated()) return res.redirect("/login");

    try {
        const { requestId } = req.body;
        if (!requestId) return res.status(400).send("Request ID required.");

        // Find the guarantor (the logged-in user)
        const guarantor = await User.findOne({ "guarantorRequests._id": requestId });
        if (!guarantor) return res.status(404).send("Request not found.");

        // Ensure the logged-in user is the guarantor
        if (!guarantor._id.equals(req.user._id)) {
            return res.status(403).send("You can only approve your own requests.");
        }

        // Locate the request
        const request = guarantor.guarantorRequests.id(requestId);

        // Update request status
        request.status = "accepted";
        request.respondedAt = new Date();

        // Update guarantor stats
        guarantor.guarantorRequestStats.totalAccepted += 1;
        guarantor.guarantorRequestStats.totalAmountApproved += request.amount;

        await guarantor.save();

        // ---- UPDATE LOAN GUARANTOR STATUS ----
        if (request.loan) {
            await Loan.updateOne(
                { _id: request.loan, "guarantors.guarantor": guarantor._id },
                {
                    $set: {
                        "guarantors.$.status": "accepted",
                        "guarantors.$.respondedAt": new Date()
                    }
                }
            );
        }

        return res.redirect("/cds-cooperative/guarantorRequest");
    } catch (err) {
        console.error(err);
        res.status(500).send("Server error.");
    }
});

// POST: Decline guarantor request
router.post('/club-de-star-cooperative/guarantorRequest/decline', async (req, res) => {
    if (!req.isAuthenticated()) return res.redirect("/login");

    try {
        const { requestId } = req.body;
        if (!requestId) return res.status(400).send("Request ID required.");

        const guarantor = await User.findOne({ "guarantorRequests._id": requestId });
        if (!guarantor) return res.status(404).send("Request not found.");

        if (!guarantor._id.equals(req.user._id)) {
            return res.status(403).send("You can only decline your own requests.");
        }

        const request = guarantor.guarantorRequests.id(requestId);

        request.status = "declined";
        request.respondedAt = new Date();

        guarantor.guarantorRequestStats.totalDeclined += 1;

        await guarantor.save();

        // ---- UPDATE LOAN GUARANTOR STATUS ----
        if (request.loan) {
            await Loan.updateOne(
                { _id: request.loan, "guarantors.guarantor": guarantor._id },
                {
                    $set: {
                        "guarantors.$.status": "declined",
                        "guarantors.$.respondedAt": new Date()
                    }
                }
            );
        }

        return res.redirect("back");
    } catch (err) {
        console.error(err);
        res.status(500).send("Server error.");
    }
});




const MIN_BALANCE = 10_000;

function calculateLoanOutstanding(loan) {
  // ...unchanged, same as your original function...
  const principal = Number(loan.amount || 0);
  const totalRepay = Number(loan.totalRepay || 0);
  const penaltyRate = Number(loan.penaltyPercentage || 0);

  let penalty = 0;
  const isOverdue = loan.status === "overdue" ||
    (loan.dueDate && new Date() > new Date(loan.dueDate));

  if (isOverdue && loan.dueDate && penaltyRate > 0) {
    const msPerDay = 1000 * 60 * 60 * 24;
    const daysOverdue = Math.max(
      0,
      Math.floor((Date.now() - new Date(loan.dueDate).getTime()) / msPerDay)
    );
    penalty = parseFloat(((totalRepay * penaltyRate) / 100 * daysOverdue).toFixed(2));
  } else if (loan.totalPenalty) {
    penalty = Number(loan.totalPenalty);
  }

  const outstanding = Number(loan.outstandingBalance || (totalRepay + penalty)) || 0;

  return {
    principal,
    interest: parseFloat((totalRepay - principal).toFixed(2)),
    penalty,
    outstanding: parseFloat(outstanding.toFixed(2)),
    isOverdue,
  };
}

/* ─── STATUS (preview) ─── */
router.get("/club-de-star-cooperative/liquidation-status", async (req, res) => {
  try {
    const userId = req.user._id;
    const source = req.query.source || "balance"; // "balance" | "roi" | "both"

    if (!["balance", "roi", "both"].includes(source)) {
      return res.status(400).json({ message: "Invalid liquidation source" });
    }

    const user = await User.findById(userId).populate("account");
    if (!user || !user.account) {
      return res.status(404).json({ message: "User account not found" });
    }

    const loan = await Loan.findOne({
      user: userId,
      status: { $in: ["approved", "overdue"] },
    });

    if (!loan) {
      return res.status(400).json({ message: "No active loan found." });
    }

    const balance = Number(user.account.balance || 0);
    const roi     = Number(user.account.accumulativeROI || 0);
    const totalPool = parseFloat((balance + roi).toFixed(2));

    const available =
      source === "balance" ? balance :
      source === "roi"     ? roi     :
      totalPool;

    const { principal, interest, penalty, outstanding, isOverdue } =
      calculateLoanOutstanding(loan);

    const eligible = available >= outstanding;
    const combinedAfter = eligible ? parseFloat((totalPool - outstanding).toFixed(2)) : null;

    return res.status(200).json({
      loanId: loan._id,
      principal,
      interest,
      penalty,
      outstanding,
      source,
      balance,
      roi,
      totalPool,
      available,
      eligible,
      shortfall: eligible ? 0 : parseFloat((outstanding - available).toFixed(2)),
      combinedAfter,
      willDeactivate: eligible ? combinedAfter < MIN_BALANCE : false,
      isOverdue,
    });
  } catch (err) {
    console.error("Liquidation status error:", err);
    return res.status(500).json({ message: "Could not load liquidation info." });
  }
});

/* ─── LIQUIDATE (action) ─── */
router.post("/loan/liquidate", async (req, res) => {
  try {
    const userId = req.user._id;
    const source = req.body.source || "balance";

    if (!["balance", "roi", "both"].includes(source)) {
      return res.status(400).json({ message: "Invalid liquidation source" });
    }

    const user = await User.findById(userId).populate("account");
    if (!user || !user.account) {
      return res.status(404).json({ message: "User account not found" });
    }

    const loan = await Loan.findOne({
      user: userId,
      status: { $in: ["approved", "overdue"] },
    });

    if (!loan) {
      return res.status(400).json({ message: "You have no active loan to liquidate" });
    }

    const account = user.account;
    const balance = Number(account.balance || 0);
    const roi     = Number(account.accumulativeROI || 0);
    const totalPool = parseFloat((balance + roi).toFixed(2));

    const available =
      source === "balance" ? balance :
      source === "roi"     ? roi     :
      totalPool;

    const { principal, interest, penalty, outstanding, isOverdue } =
      calculateLoanOutstanding(loan);

    if (available < outstanding) {
      const shortfall = parseFloat((outstanding - available).toFixed(2));
      return res.status(400).json({
        eligible: false,
        message:
          `Insufficient ${source === "both" ? "combined balance" : source === "roi" ? "ROI" : "savings"} to liquidate this loan. ` +
          `Available (₦${available.toLocaleString()}) is short by ₦${shortfall.toLocaleString()} ` +
          `of the total amount owed (₦${outstanding.toLocaleString()}, including ` +
          `principal, interest${penalty > 0 ? ", and penalty" : ""}).`,
        summary: { available, outstanding, shortfall, principal, interest, penalty, source },
      });
    }

    /* Split deduction — balance first, spill into ROI for "both" */
    let balanceUsed = 0;
    let roiUsed     = 0;

    if (source === "balance") {
      balanceUsed = outstanding;
    } else if (source === "roi") {
      roiUsed = outstanding;
    } else {
      balanceUsed = Math.min(outstanding, balance);
      roiUsed     = parseFloat((outstanding - balanceUsed).toFixed(2));
    }

    const combinedAfter  = parseFloat((totalPool - outstanding).toFixed(2));
    const willDeactivate = combinedAfter < MIN_BALANCE;

    const updateQuery = { _id: account._id };
    if (balanceUsed > 0) updateQuery.balance = { $gte: balanceUsed };
    if (roiUsed > 0)     updateQuery.accumulativeROI = { $gte: roiUsed };

    const incFields = {};
    if (balanceUsed > 0) incFields.balance = -balanceUsed;
    if (roiUsed > 0)     incFields.accumulativeROI = -roiUsed;

    const updatedAccount = await Account.findOneAndUpdate(
      updateQuery,
      { $inc: incFields },
      { new: true }
    );

    if (!updatedAccount) {
      return res.status(400).json({
        message:
          "Insufficient balance. A concurrent transaction may have changed your balance — please try again.",
      });
    }

    let updatedLoan;
    try {
      updatedLoan = await Loan.findByIdAndUpdate(
        loan._id,
        {
          status: "repaid",
          outstandingBalance: 0,
          repaidAt: new Date(),
          repaymentMethod: "liquidation",
        },
        { new: true }
      );
      if (!updatedLoan) throw new Error("Loan not found during liquidation");
    } catch (loanErr) {
      // refund whichever fields were actually debited
      const refundInc = {};
      if (balanceUsed > 0) refundInc.balance = balanceUsed;
      if (roiUsed > 0)     refundInc.accumulativeROI = roiUsed;
      await Account.findByIdAndUpdate(account._id, { $inc: refundInc });
      console.error("Liquidation loan-close failed, refunded account:", loanErr);
      return res.status(500).json({
        message: "Liquidation could not be completed. Nothing was deducted — please try again.",
      });
    }

    const reference = `LIQ-${crypto.randomUUID()}`;

    const withdrawal = await Withdrawal.create({
      user: userId,
      amount: outstanding,
      reference,
      bankName: user.bankDetails?.bankName || "N/A",
      accountName: user.bankDetails?.accountName || "N/A",
      accountNumber: user.bankDetails?.accountNumber || "N/A",
      type: "liquidation",
      source,                 // NEW
      balanceDeducted: balanceUsed,  // NEW
      roiDeducted: roiUsed,          // NEW
      penaltyRate: 0,
      penaltyAmount: 0,
      netAmount: outstanding,
      payoutType: "immediate",
      phase1Amount: outstanding,
      phase2Amount: 0,
      triggeredDeactivation: willDeactivate,
      status: "success",
      processedAt: new Date(),
      loanLiquidated: loan._id,
      liquidationBreakdown: { principal, interest, penalty, source, balanceUsed, roiUsed },
    });

    const transaction = await Transaction.create({
      user: userId,
      type: "loan_repayment",
      amount: outstanding,
      status: "successful",
      method: "liquidation",
      reference,
      description:
        `Loan liquidated from ${source === "both" ? "balance + ROI" : source} — principal ₦${principal.toLocaleString()} + ` +
        `interest ₦${interest.toLocaleString()}` +
        `${penalty > 0 ? ` + penalty ₦${penalty.toLocaleString()}` : ""} = ` +
        `₦${outstanding.toLocaleString()} debited.`,
    });

    if (willDeactivate) {
      await User.findByIdAndUpdate(userId, { status: "inactive" });
    }

    return res.status(200).json({
      eligible: true,
      success: true,
      message: willDeactivate
        ? "Loan liquidated successfully. Your account has been deactivated as your combined balance is now below ₦10,000."
        : "Loan liquidated successfully.",
      withdrawalId: withdrawal._id,
      transactionId: transaction._id,
      summary: {
        principal,
        interest,
        penalty,
        totalLiquidated: outstanding,
        source,
        balanceUsed,
        roiUsed,
        balanceAfter: parseFloat((balance - balanceUsed).toFixed(2)),
        roiAfter:     parseFloat((roi - roiUsed).toFixed(2)),
        combinedAfter,
        deactivated: willDeactivate,
        wasOverdue: isOverdue,
      },
    });
  } catch (err) {
    console.error("Liquidation Error:", err);
    return res.status(500).json({
      message: err.message || "Unable to process liquidation",
    });
  }
});
module.exports = router;