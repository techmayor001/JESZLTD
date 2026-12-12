const express = require("express"); 
const router = express.Router();
const User = require("../models/User");
const Payment = require("../models/Payment");
const Account = require("../models/Account");
const Transaction = require("../models/Transaction");
const Settings = require("../models/Settings");
const Loan = require("../models/Loan");
const CompanyROI = require("../models/companyRoiSchema");
const Withdrawal = require("../models/Withdrawal");
const Role = require("../models/Role");
const Poll = require("../models/Poll");
const { sendAdminWithdrawalAlert } = require("../utils/withdrawalAdmin");
const { isRoiConversionEnabled, ROI_CONVERSION_OFF_MSG } = require("../utils/roiConversionGuard");

const Notification = require("../models/Notification");
const mongoose     = require("mongoose");
const crypto = require("crypto");
const { computeDueDate } = require("../utils/loanTime");
const { computeRolloverWindow } = require("../utils/rolloverWindow");

// Same helper as the loan page (better: export it from utils/loanTime.js and import it in both files)
function daysUntil(due, from = new Date()) {
  const day = d => {
    const [y, m, dd] = new Date(d)
      .toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" })
      .split("-").map(Number);
    return Date.UTC(y, m - 1, dd);
  };
  return Math.round((day(due) - day(from)) / 86400000);
}

// Money helper — always 2dp, avoids float drift
const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;




router.get('/', (req,res)=>{
    res.render("static/index")
})

router.get('/gallery', (req,res)=>{
    res.render("static/gallery")
})

router.get('/about-us', (req,res)=>{
    res.render("static/about")
})

router.get('/ads', (req,res)=>{
  res.render("static/ads")
});



router.get('/cds-cooperative', async (req, res) => {
  try {
    const referralCode = req.query.ref || "";

    const settings = await Settings.getSettings();
    const registrationFee = settings.registrationFees.adultRegistrationFee;
    const companyAccount  = settings.companyAccount;

    res.render("auth/auth", {
      referralCode,
      registrationFee,
      companyAccount,   // { bankName, accountNumber, accountName }
    });
  } catch (err) {
    console.error("Error fetching settings:", err);
    res.status(500).send("Internal Server Error");
  }
});

router.get('/onboard/club-de-star-cooperative/bylaws', async (req, res) => {
  try {
    const referralCode = req.query.ref || "";

    // Fetch settings (create default if not exists)
    const settings = await Settings.getSettings();
    const registrationFee = settings.registrationFees.adultRegistrationFee;

    // Render the page and pass registration fee
    res.render("auth/bylaws", { 
      referralCode,
      registrationFee 
    });
  } catch (err) {
    console.error("Error fetching settings:", err);
    res.status(500).send("Internal Server Error");
  }
});

router.get("/cds-cooperative/dashboard", async (req, res) => {
 
  function getCurrentMonthKey() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  }
 
  function safeAddMoney(a, b) {
    return (Math.round(a * 100) + Math.round(b * 100)) / 100;
  }
 
  if (!req.isAuthenticated()) return res.redirect("/login");
 
  try {
    const user = await User.findById(req.user._id)
      .populate({
        path: "account",
        populate: { path: "accountType", model: "MemberType" }
      })
      .populate("referredUsers")
      .exec();
 
    if (!user) {
      console.error("User not found");
      return res.redirect("/login");
    }
 
    // Merge role from req.user (already populated by Passport)
    user.role = req.user.role;
 
    const users = await User.find({}).populate("account");
 
    const memberSavings   = Number(user.account?.balance || 0);
    const accumulativeROI = Number(user.account?.accumulativeROI || 0);
    const totalBalance    = safeAddMoney(memberSavings, accumulativeROI);
 
    console.log("Member Savings:",   memberSavings);
    console.log("Accumulative ROI:", accumulativeROI);
    console.log("Total Balance:",    totalBalance);
 
    // Monthly ROI
    const currentMonthKey = getCurrentMonthKey();
    let monthlyROI = 0;
    if (user.account?.monthlyRoiHistory?.length) {
      monthlyROI = user.account.monthlyRoiHistory
        .filter(m => m.month === currentMonthKey)
        .reduce((sum, m) => safeAddMoney(sum, Number(m.roi || 0)), 0);
    }
    console.log("Monthly ROI:", monthlyROI);
 
    // ── Total savings across ALL accounts (members + kiddies) ──
    const allMemberAccounts = await Account.find({});
 
    const totalSavingsAllMembers = allMemberAccounts.reduce(
      (sum, acc) => sum + Number(acc.balance || 0), 0
    );
    console.log("Total Savings of All Members:", totalSavingsAllMembers);
 
    const latestROI              = await CompanyROI.findOne().sort({ createdAt: -1 });
    const totalInterestCollected = Number(latestROI?.totalInterestCollected || 0);
    const companyCharge          = Number(latestROI?.companyCharge          || 0);
    const netInterestForRoi      = Number(latestROI?.netInterestForRoi      || 0);
 
    // console.log("Total Interest Collected:", totalInterestCollected);
    // console.log("Company Charge (ROI):",     companyCharge);
    // console.log("Net Interest for ROI:",     netInterestForRoi);
 
    // Load settings dynamically
    const settings           = await Settings.getSettings();
    const roiOperatingCharge = Number(settings.otherFees.roiOperatingCharge || 0);
    console.log("ROI Operating Charge from Settings:", roiOperatingCharge);
 
    const companyAccount  = settings.companyAccount  || {};
    const maintenanceMode = settings.maintenanceMode || { enabled: false, message: "" };
 
    // User share calculation
    let sharePercentageDisplay = 0;
    if (totalSavingsAllMembers > 0 && memberSavings > 0) {
      const rawShare         = (memberSavings / totalSavingsAllMembers) * 100;
      const shareAfterCharge = rawShare - roiOperatingCharge;
      sharePercentageDisplay = Math.max(0, Number(shareAfterCharge.toFixed(2)));
    }
    console.log("User Share % after company charge:", sharePercentageDisplay);
 
    // ROI calculation
    let ROI = 0, userShare = 0, companyChargeOnUser = 0;
    if (totalSavingsAllMembers > 0 && totalInterestCollected > 0 && memberSavings > 0) {
      userShare           = (memberSavings / totalSavingsAllMembers) * totalInterestCollected;
      companyChargeOnUser = userShare * (roiOperatingCharge / 100);
      ROI                 = userShare - companyChargeOnUser;
    }
 
    const ROI_display           = Number(ROI.toFixed(2));
    const userShare_display     = Number(userShare.toFixed(2));
    const companyCharge_display = Number(companyChargeOnUser.toFixed(2));
 
    const monthsSinceJoin = Math.floor(
      (new Date() - user.createdAt) / (1000 * 60 * 60 * 24 * 30)
    );
 
    // ── Active loan ───────────────────────────────────────────────────────────
    const activeLoan = await Loan.findOne({
      user:   user._id,
      status: { $in: ["approved", "overdue"] }
    }).populate("duration");
 
    const loanIsOverdue    = activeLoan?.status === "overdue"     || false;
    const loanTotalPenalty = Number(activeLoan?.totalPenalty      || 0);
    const loanOutstanding  = Number(
      activeLoan?.outstandingBalance || activeLoan?.totalRepay    || 0
    );
    const loanPenaltyRate  = Number(
      activeLoan?.duration?.penaltyPercentage ?? activeLoan?.penaltyPercentage ?? 0
    );

    // ── Due date / days left / rollover window (same logic as loan page) ──
    let dueDate = null, daysUntilDue = null, rolloverWindow = null;
    if (activeLoan) {
      const loanObj = activeLoan.toObject();
      if (loanObj.dueDate) {
        dueDate = new Date(loanObj.dueDate);
      } else if (loanObj.duration) {
        dueDate = computeDueDate(
          loanObj.createdAt,
          loanObj.duration.duration,
          loanObj.duration.durationUnit || "months"
        );
      }
      if (dueDate) daysUntilDue = Math.max(0, daysUntil(dueDate));
      rolloverWindow = computeRolloverWindow(loanObj, settings);
    }

    // ── Rollover pending check ──
    let rolloverPending = false;
    if (activeLoan) {
      const pendingRollover = await Payment.findOne({
        loanId: activeLoan._id,
        type:   "rollover_request",
        status: { $in: ["pending", "approved", "success"] }
      }).lean();
      rolloverPending = !!pendingRollover;
    }
 
    const interestRate = user.account?.accountType?.interestRate || 0;
 
    const currentYear = new Date().getFullYear();
    const forcefulWithdrawalCount = await Withdrawal.countDocuments({
      user: req.user._id,
      type: "ondemand",
      status: "success",
      createdAt: {
        $gte: new Date(`${currentYear}-01-01`),
        $lte: new Date(`${currentYear}-12-31`)
      }
    });
 
    // console.log("Forceful Withdrawal Count:", forcefulWithdrawalCount);
    // console.log("User Role:",                user.role?.name);
    // console.log("User Permissions Count:",   user.role?.permissions?.length || 0);
 
    // ── Active polls, with this user's own vote attached ──
    const activePollDocs = await Poll.find({ status: "active" })
      .sort({ createdAt: -1 })
      .lean();
 
    const polls = activePollDocs.map((p) => {
      const voteEntry = (p.votes || []).find(
        (v) => v.user.toString() === user._id.toString()
      );
      return {
        _id: p._id,
        title: p.title,
        description: p.description,
        status: p.status,
        closesAt: p.closesAt,
        supportCount: p.supportCount || 0,
        againstCount: p.againstCount || 0,
        userVote: voteEntry ? voteEntry.choice : null,
      };
    });

    // ── Latest 5 transactions for the Recent Activity card ──
    const recentTransactions = await Transaction.find({ user: user._id })
      .sort({ createdAt: -1 })
      .limit(5)
      .lean();
 
    res.render("dashboard/user/user-dashboard", {
      user,
      users,
      recentTransactions, 
      dueDate,
      daysUntilDue,
      rolloverWindow,
 
      accountBalance:  memberSavings,
      accumulativeROI,
      totalBalance,
 
      monthlyROI,
      sharePercentage: sharePercentageDisplay,
 
      allMembersTotalSavings: totalSavingsAllMembers,
 
      forceWithdrawalCharge:  settings.otherFees.forceWithdrawalCharge || 2.5,
      forcefulWithdrawalCount,
      roiOperatingCharge,
 
      totalInterestCollected,
      companyCharge,
      netInterestForRoi,
 
      userShare:           userShare_display,
      companyChargeOnUser: companyCharge_display,
      ROI:                 ROI_display,
 
      monthsSinceJoin,
 
      loan:             activeLoan,
      loanIsOverdue,
      loanTotalPenalty,
      loanOutstanding,
      loanPenaltyRate,
 
      interestRate,
 
      companyAccount,
      maintenanceMode,
      rolloverPending,
      roiConversionEnabled: settings.roiConversion?.enabled !== false,
 
      polls,
    });
 
  } catch (err) {
    console.error("Dashboard fetch error:", err);
    res.redirect("/login");
  }
});



const MIN_BALANCE = 10_000; // ₦10,000 floor


router.post("/withdraw", async (req, res) => {
  if (!req.isAuthenticated()) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  try {
    const userId = req.user._id;
    const { type, amount: rawAmount, source: rawSource } = req.body;
    const amount = Number(rawAmount);
    const source = rawSource || "balance"; // "balance" | "roi" | "both"

    /* ═══════════════════════════════════════════════════════════════════════
       1. BASIC VALIDATION
    ═══════════════════════════════════════════════════════════════════════ */
    if (!type || !rawAmount || amount <= 0) {
      return res.status(400).json({ message: "Invalid withdrawal data" });
    }

    if (!["regular", "ondemand"].includes(type)) {
      return res.status(400).json({ message: "Invalid withdrawal type" });
    }

    if (!["balance", "roi", "both"].includes(source)) {
      return res.status(400).json({ message: "Invalid withdrawal source" });
    }

    const user = await User.findById(userId)
      .populate({
        path: "account",
        populate: { path: "accountType", model: "MemberType" },
      })
      .populate({
        path: "loans",
        match: { status: { $in: ["pending", "approved", "overdue"] } },
      });

    if (!user || !user.account) {
      return res.status(404).json({ message: "User account not found" });
    }

    const account    = user.account;
    const memberType = account.accountType;
    const balance    = Number(account.balance || 0);
    const roi        = Number(account.accumulativeROI || 0);
    const totalPool  = parseFloat((balance + roi).toFixed(2));

    // ── Which pool applies given the chosen source ──
    const available =
      source === "balance" ? balance :
      source === "roi"     ? roi     :
      totalPool;

    const halfAvailable = parseFloat((available / 2).toFixed(2));

    if (user.loans && user.loans.length > 0) {
      return res.status(403).json({
        message: "You cannot withdraw while you have an active loan",
      });
    }

    /* ═══════════════════════════════════════════════════════════════════════
       4. GUARANTOR ACTIVE LOAN CHECK (checked against combined total)
    ═══════════════════════════════════════════════════════════════════════ */
    const activeGuaranteedLoan = await Loan.findOne({
      guarantors: { $elemMatch: { guarantor: userId, status: "accepted" } },
      status: { $in: ["pending", "approved", "overdue"] },
    });

    if (activeGuaranteedLoan && amount >= totalPool) {
      return res.status(403).json({
        message: "You cannot withdraw your full balance while you are a guarantor on an active loan",
      });
    }

    /* ═══════════════════════════════════════════════════════════════════════
       5. BANK DETAILS CHECK
    ═══════════════════════════════════════════════════════════════════════ */
    if (
      !user.bankDetails?.bankName ||
      !user.bankDetails?.accountNumber ||
      !user.bankDetails?.accountName
    ) {
      return res.status(400).json({
        message: "Please update your bank details before requesting withdrawal",
      });
    }

    if (amount > available) {
      return res.status(400).json({
        message: `Insufficient ${source === "both" ? "combined balance" : source === "roi" ? "ROI" : "savings"} to cover this withdrawal`,
      });
    }

    /* ═══════════════════════════════════════════════════════════════════════
       7. REGULAR WITHDRAWAL — WINDOW CHECK
    ═══════════════════════════════════════════════════════════════════════ */
    if (type === "regular") {
      const today = new Date();
      if (today.getMonth() !== 11 || today.getDate() < 1 || today.getDate() > 10) {
        return res.status(403).json({
          message: "Regular withdrawals are only allowed between December 1st and 10th",
        });
      }
    }

    /* ═══════════════════════════════════════════════════════════════════════
       8. ON-DEMAND WITHDRAWAL — RULES
    ═══════════════════════════════════════════════════════════════════════ */
    const isOnDemand = type === "ondemand";

    if (isOnDemand) {
      if (memberType && memberType.allowForcedWithdrawal === false) {
        return res.status(403).json({
          message: "On-demand withdrawals are not permitted for your membership type",
        });
      }

      const currentYear = new Date().getFullYear();

      const yearOnDemands = await Withdrawal.find({
        user: userId,
        type: "ondemand",
        status: "success",
        createdAt: {
          $gte: new Date(`${currentYear}-01-01T00:00:00.000Z`),
          $lte: new Date(`${currentYear}-12-31T23:59:59.999Z`),
        },
      }).sort({ createdAt: 1 });

      const onDemandCount = yearOnDemands.length;

      if (onDemandCount >= 2) {
        return res.status(403).json({
          message: "You have reached the maximum of 2 on-demand withdrawals for this year",
        });
      }

      /* Amount cap: ≤ 50% of whichever pool was selected */
      if (amount > halfAvailable) {
        return res.status(400).json({
          message: `On-demand withdrawals cannot exceed 50% of your selected balance. Maximum allowed: ₦${halfAvailable.toLocaleString("en-NG", { minimumFractionDigits: 2 })}`,
        });
      }

      if (onDemandCount === 1) {
        const firstDate   = new Date(yearOnDemands[0].createdAt);
        const earliestNext = new Date(firstDate);
        earliestNext.setMonth(earliestNext.getMonth() + 1);

        if (new Date() < earliestNext) {
          const availableFrom = earliestNext.toLocaleDateString("en-NG", {
            day: "numeric", month: "long", year: "numeric",
          });
          return res.status(403).json({
            message: `Your second on-demand withdrawal is available from ${availableFrom} (at least 1 month after your first)`,
          });
        }
      }
    }

    /* ═══════════════════════════════════════════════════════════════════════
       9. SPLIT THE DEDUCTION ACROSS BALANCE / ROI
       "both" => balance first, spill remainder into ROI.
       (Flip these two lines if you'd rather draw ROI first.)
    ═══════════════════════════════════════════════════════════════════════ */
    let balanceUsed = 0;
    let roiUsed     = 0;

    if (source === "balance") {
      balanceUsed = amount;
    } else if (source === "roi") {
      roiUsed = amount;
    } else {
      balanceUsed = Math.min(amount, balance);
      roiUsed     = parseFloat((amount - balanceUsed).toFixed(2));
    }

    /* ═══════════════════════════════════════════════════════════════════════
       10. DEACTIVATION — combined total after < ₦10,000
    ═══════════════════════════════════════════════════════════════════════ */
    const combinedAfter  = parseFloat((totalPool - amount).toFixed(2));
    const willDeactivate = combinedAfter < MIN_BALANCE;

    /* ═══════════════════════════════════════════════════════════════════════
       11. FEE + PAYOUT CALCULATION (on-demand only)
    ═══════════════════════════════════════════════════════════════════════ */
    const penaltyRate   = isOnDemand ? Number(memberType?.forceWithdrawalPenalty ?? 2.5) : 0;
    const rate          = penaltyRate / 100;
    const penaltyAmount = isOnDemand ? parseFloat((amount * rate).toFixed(2)) : 0;
    const netAmount     = parseFloat((amount - penaltyAmount).toFixed(2));

    const payoutType   = "immediate";
    const phase1Amount = isOnDemand ? netAmount : amount;
    const phase2Amount = 0;

    const withdrawalType = type;
    const reference       = `WD-${crypto.randomUUID()}`;
    const sourceLabel     = source === "both" ? "balance + ROI" : source === "roi" ? "ROI" : "savings balance";
    const description     = isOnDemand
      ? `On-demand withdrawal (${sourceLabel}) — gross ₦${amount.toLocaleString()} | ` +
        `fee ${penaltyRate}% = ₦${penaltyAmount.toLocaleString()} | ` +
        `net ₦${netAmount.toLocaleString()} (immediate)`
      : `Regular withdrawal (${sourceLabel}) — ₦${amount.toLocaleString()}`;

    /* ═══════════════════════════════════════════════════════════════════════
       12. ATOMIC DEDUCTION — condition covers both fields having enough
    ═══════════════════════════════════════════════════════════════════════ */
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
        message: "Insufficient balance. A concurrent request may have already processed this withdrawal.",
      });
    }

    /* ═══════════════════════════════════════════════════════════════════════
       13. CREATE WITHDRAWAL RECORD
    ═══════════════════════════════════════════════════════════════════════ */
    const withdrawal = await Withdrawal.create({
      user:                  userId,
      amount,
      reference,
      bankName:              user.bankDetails.bankName,
      accountName:           user.bankDetails.accountName,
      accountNumber:         user.bankDetails.accountNumber,
      type:                  withdrawalType,
      source,                    // NEW — "balance" | "roi" | "both"
      balanceDeducted:       balanceUsed,   // NEW
      roiDeducted:           roiUsed,       // NEW
      penaltyRate,
      penaltyAmount,
      netAmount,
      payoutType,
      phase1Amount,
      phase2Amount,
      triggeredDeactivation: willDeactivate,
      status:                "pending",
    });

    /* ═══════════════════════════════════════════════════════════════════════
       14. CREATE TRANSACTION RECORD
    ═══════════════════════════════════════════════════════════════════════ */
    const transaction = await Transaction.create({
      user:        userId,
      type:        "withdrawal",
      amount,
      status:      "pending",
      method:      "manual",
      reference,
      description,
    });

        // ── Notify admin inbox (never blocks the request) ──
    try {
      await sendAdminWithdrawalAlert({
        memberName:    `${user.firstName} ${user.lastName}`,
        membershipID:  user.membershipID,
        memberEmail:   user.email,
        amount,
        netAmount,
        penaltyAmount,
        penaltyRate,
        type,
        source,
        bankName:      user.bankDetails.bankName,
        accountName:   user.bankDetails.accountName,
        accountNumber: user.bankDetails.accountNumber,
        willDeactivate,
        reference,
        reviewUrl:     `${process.env.BASE_URL}/admin/manage-withdrawals`,
      });
    } catch (mailErr) {
      console.error("Admin withdrawal alert failed:", mailErr);
    }

    return res.status(201).json({
      success:       true,
      deactivated:   false,
      willDeactivate,
      message:       willDeactivate
        ? "Withdrawal submitted. Your account will be deactivated once the admin processes this request."
        : "Withdrawal request submitted successfully",
      withdrawalId:  withdrawal._id,
      transactionId: transaction._id,
      summary: {
        grossAmount:   amount,
        source,
        balanceUsed,
        roiUsed,
        penaltyRate,
        penaltyAmount,
        netAmount,
        payoutType,
        phase1Amount,
        phase2Amount,
        balanceAfter: parseFloat((balance - balanceUsed).toFixed(2)),
        roiAfter:     parseFloat((roi - roiUsed).toFixed(2)),
        combinedAfter,
      },
    });

  } catch (err) {
    console.error("Withdrawal Error:", err);
    return res.status(500).json({
      message: err.message || "Unable to process withdrawal",
    });
  }
});
// ENDS -------------- EDISON OVICIAL 


/* ═══════════════════════════════════════════════════════════════════════════
   ROI → SAVINGS CONVERSION
   Moves `amount` from account.accumulativeROI into account.balance.
   Combined (savings + ROI) total is unchanged, so the ₦10,000 floor is never
   affected. Atomic: the $gte guard on accumulativeROI makes double-submits and
   concurrent withdrawals safe.
═══════════════════════════════════════════════════════════════════════════ */
const MIN_ROI_CONVERSION = 1; // ₦1


router.post("/cds-cooperative/roi/convert", async (req, res) => {
  if (!req.isAuthenticated()) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }

  try {
    // ── Admin kill-switch (Settings → ROI conversion) ──
    if (!(await isRoiConversionEnabled())) {
      return res.status(403).json({
        success: false,
        roiConversionDisabled: true,
        message: ROI_CONVERSION_OFF_MSG,
      });
    }

    const amount = round2(req.body.amount);

    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ success: false, message: "Enter a valid amount." });
    }
    if (amount < MIN_ROI_CONVERSION) {
      return res.status(400).json({
        success: false,
        message: `Minimum conversion is ₦${MIN_ROI_CONVERSION.toLocaleString()}.`,
      });
    }

    const user = await User.findById(req.user._id).populate("account");
    if (!user || !user.account) {
      return res.status(404).json({ success: false, message: "Account not found." });
    }
    if (user.status === "pending") {
      return res.status(403).json({
        success: false,
        message: "Complete KYC verification before converting ROI.",
      });
    }

    const account       = user.account;
    const roiBefore     = Number(account.accumulativeROI || 0);
    const balanceBefore = Number(account.balance || 0);

    if (amount > roiBefore) {
      return res.status(400).json({
        success: false,
        message: `Amount exceeds your available ROI (₦${roiBefore.toLocaleString("en-NG", { minimumFractionDigits: 2 })}).`,
      });
    }

    const reference = `RC-${crypto.randomUUID()}`;

    // Atomic: only succeeds if ROI is still >= amount
    const updated = await Account.findOneAndUpdate(
      { _id: account._id, accumulativeROI: { $gte: amount } },
      {
        $inc:  { balance: amount, accumulativeROI: -amount },
        $set:  { updatedAt: new Date() },
        $push: { roiConversionHistory: { amount, reference, createdAt: new Date(), balanceBefore, roiBefore } },
      },
      { new: true }
    );

    if (!updated) {
      return res.status(400).json({
        success: false,
        message: "Your ROI balance changed. Refresh and try again.",
      });
    }

    // Ledger entry — must never block the conversion.
    // NOTE: if your Transaction schema restricts `type` with an enum, add "roi_conversion" to it.
    try {
      await Transaction.create({
        user:        user._id,
        type:        "roi_conversion",
        amount,
        status:      "success",
        method:      "internal",
        reference,
        description: `ROI converted to savings — ₦${amount.toLocaleString()}`,
      });
    } catch (txErr) {
      console.error("ROI conversion transaction log failed:", txErr.message);
    }

    // In-app notification — best effort
    try {
      await Notification.create({
        recipient: user._id,
        title:     "ROI converted to savings",
        message:   `₦${amount.toLocaleString()} was moved from your ROI earnings to your savings balance.`,
        type:      "roi",
        actionUrl: "/cds-cooperative/dashboard",
      });
    } catch (nErr) {
      console.error("ROI conversion notification failed:", nErr.message);
    }

    const balanceAfter = round2(Number(updated.balance || 0));
    const roiAfter     = round2(Number(updated.accumulativeROI || 0));

    return res.status(200).json({
      success: true,
      message: "ROI converted to savings.",
      reference,
      summary: {
        amount,
        balanceBefore: round2(balanceBefore),
        balanceAfter,
        roiBefore:     round2(roiBefore),
        roiAfter,
        combinedTotal: round2(balanceAfter + roiAfter),
      },
    });
  } catch (err) {
    console.error("ROI conversion error:", err);
    return res.status(500).json({ success: false, message: "Unable to convert ROI right now." });
  }
});


/* ═══════════════════════════════════════════════════════════════════════════
   MONTHLY ROI HISTORY — per-month totals + overall totals
═══════════════════════════════════════════════════════════════════════════ */
router.get("/cds-cooperative/roi/history", async (req, res) => {
  if (!req.isAuthenticated()) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }

  try {
    const user = await User.findById(req.user._id).select("account").lean();
    if (!user || !user.account) {
      return res.status(404).json({ success: false, message: "Account not found." });
    }

    const account = await Account.findById(user.account)
      .select("balance accumulativeROI monthlyRoiHistory roiConversionHistory")
      .lean();

    if (!account) {
      return res.status(404).json({ success: false, message: "Account not found." });
    }

    // Collapse duplicate entries for the same month
    const byMonth = new Map();
    (account.monthlyRoiHistory || []).forEach(m => {
      if (!m || !m.month) return;
      byMonth.set(m.month, round2((byMonth.get(m.month) || 0) + Number(m.roi || 0)));
    });

    const months = Array.from(byMonth.entries())
      .map(([month, roi]) => ({ month, roi }))
      .sort((a, b) => (a.month < b.month ? 1 : -1)); // newest first

    const lifetimeEarned = round2(months.reduce((s, m) => s + m.roi, 0));

    const conversions = (account.roiConversionHistory || [])
      .filter(c => !c.reversed)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    const totalConverted = round2(conversions.reduce((s, c) => s + Number(c.amount || 0), 0));

    return res.json({
      success: true,
      months,
      lifetimeEarned,
      totalConverted,
      available: round2(Number(account.accumulativeROI || 0)),
      savings:   round2(Number(account.balance || 0)),
      conversions: conversions.slice(0, 10).map(c => ({
        amount:    Number(c.amount || 0),
        reference: c.reference,
        createdAt: c.createdAt,
      })),
    });
  } catch (err) {
    console.error("ROI history error:", err);
    return res.status(500).json({ success: false, message: "Could not load ROI history." });
  }
});

// Lightweight live status — polled by the dashboard so the UI reacts to the admin toggle without a refresh
router.get("/cds-cooperative/roi/status", async (req, res) => {
  if (!req.isAuthenticated()) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }
  try {
    res.set("Cache-Control", "no-store");
    return res.json({ success: true, enabled: await isRoiConversionEnabled() });
  } catch (err) {
    console.error("ROI status error:", err);
    return res.status(500).json({ success: false });
  }
});

router.get("/cds-cooperative/transaction", async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.redirect("/login");
    }

    const user = await User.findById(req.user._id)
      .populate({
        path: "account",
        populate: { path: "accountType", model: "MemberType" }
      })
      .populate("referredUsers")
      .exec();

    if (!user) {
      console.error("User not found");
      return res.redirect("/login");
    }

    // Merge role from req.user (already populated by Passport)
    user.role = req.user.role;

    // Fetch transactions, latest first
    const transactions = await Transaction.find({ user: user._id }).sort({ createdAt: -1 });

    // Fetch user account
    const account = user.account;

    // --- Calculate dynamic statistics ---
    let totalDeposits = 0;
    let totalWithdrawals = 0;
    let totalLoanPayments = 0;

    transactions.forEach(tx => {
      if (tx.type === 'deposit') totalDeposits += tx.amount;
      else if (tx.type === 'withdrawal') totalWithdrawals += tx.amount;
      else if (tx.type === 'loan_payment') totalLoanPayments += tx.amount;
    });

    const roiEarned = account?.accumulativeROI || 0;

    res.render("dashboard/user/transaction", {
      user,
      account,
      transactions,
      totalDeposits,
      totalWithdrawals,
      totalLoanPayments,
      roiEarned
    });

  } catch (err) {
    console.error("Transaction fetch error:", err);
    res.status(500).send("Error fetching transactions.");
  }
});
// ENDS 



// ROI ROUTE 
router.get("/club-de-star-cooperative/roiCalculator", async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect("/login");

  try {
    // Fetch full user data
    const user = await User.findById(req.user._id)
      .populate("loans")
      .populate("account")
      .exec();

    if (!user) return res.redirect("/login");

    // Fetch all users (for reference display)
    const users = await User.find({});

    // --- 1. User account balance ---
    const accountBalance = user.account?.balance || 0;
    const monthlyROI = user.account?.monthlyROI || 0;
    const accumulativeROI = user.account?.accumulativeROI || 0;

    // --- 2. Total savings from all members ---
    const allAccounts = await Account.find({});
    const allMembersTotalSavings = allAccounts.reduce(
      (sum, acc) => sum + (acc.balance || 0),
      0
    );

    // --- 3. Total interests from approved loans ---
    const allLoans = await Loan.find({ status: "approved" })
      .populate("user account");

    const totalLoanInterest = allLoans.reduce((sum, loan) => {
      const rate = loan.user.account.accountType === "CD" ? 0.05 : 0.10;
      return sum + loan.amount * rate;
    }, 0);

    // --- 4. ROI calculation for THIS user ---
    const ROI = allMembersTotalSavings > 0
      ? (accountBalance / allMembersTotalSavings) * totalLoanInterest * 0.9
      : 0;

    // Render ROI calculator page
    res.render("dashboard/roi", {
      user,
      users,
      ROI,
      accountBalance,
      monthlyROI,
      accumulativeROI,
      allMembersTotalSavings,
      totalLoanInterest
    });

  } catch (err) {
    console.error("ROI Calculator error:", err);
    res.redirect("/club-de-star-cooperative/dashboard");
  }
});

// ENDS 


// Profile route
router.get("/cds-cooperative/profile", async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.redirect("/login");

    const user = await User.findById(req.user._id)
      .populate({
        path: "account",
        populate: { path: "accountType" }
      })
      .populate("loans")
      .populate("referredUsers")
      .exec();

    if (!user) return res.redirect("/login");

    const accountBalance = user.account?.balance || 0;
    const activeLoan = user.loans.find(l => l.status === "active") || null;
    const ROI = user.account?.monthlyROI || 0;
    const totalReferrals = user.referredUsers.length;
    const memberType = user.account?.accountType || null;

    // ── ADD THIS ──
    const pendingGuarantorCount = user.guarantorRequests
      ? user.guarantorRequests.filter(r => r.status === "pending").length
      : 0;

    const nigeriaBanks = [
      "Access Bank", "Citibank Nigeria", "Ecobank Nigeria", "Fidelity Bank",
      "First Bank of Nigeria", "FCMB", "GTB", "Heritage Bank", "Keystone Bank",
      "Providus Bank", "Polaris Bank", "Stanbic IBTC", "Standard Chartered",
      "Sterling Bank", "SunTrust Bank", "Union Bank", "UBA", "Unity Bank",
      "Wema Bank", "Zenith Bank",
      "Opay", "Kuda Bank", "ALAT by Wema", "Rubies Bank", "FairMoney",
      "Carbon", "V Bank", "Aella Credit", "PalmPay", "Paycom", "Chipper Cash", "Flutterwave"
    ];

    res.render("dashboard/user/profile", {
      user,
      memberType,
      accountBalance,
      loan: activeLoan,
      ROI,
      totalReferrals,
      pendingGuarantorCount,   // ← ADD
      success: req.query.success || null,
      error: req.query.error || null,
      nigeriaBanks
    });
  } catch (err) {
    console.error("Profile fetch error:", err);
    res.status(500).send("Error fetching profile details.");
  }
});

router.get("/cds-cooperative/kyc", async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.redirect("/login");

    const user = await User.findById(req.user._id)
      .populate("account")
      .exec();

    if (!user) return res.redirect("/login");

    const accountBalance = user.account?.balance || 0;

    const hasAllKycDocs = Boolean(
      user.addressProof &&
      user.passportPhoto &&
      user.idType &&
      user.idNumber &&
      user.idFile &&
      user.signature
    );

    const kycStatus = hasAllKycDocs ? "submitted" : "not_submitted";

    // ✅ Normalize stored paths → web URLs
    // "public\\media\\uploads\\file.jpg" → "/media/uploads/file.jpg"
    const normalizeDocPath = (p) => {
      if (!p) return null;
      return '/' + p.replace(/\\/g, '/').replace(/^public\//, '');
    };

    const kycDocs = {
      addressProof:  normalizeDocPath(user.addressProof),
      passportPhoto: normalizeDocPath(user.passportPhoto),
      idFile:        normalizeDocPath(user.idFile),
      signature:     normalizeDocPath(user.signature),
    };

    res.render("dashboard/user/kyc", {
      user,
      kycDocs,      // ← clean URLs ready for <img src> / <iframe src>
      accountBalance,
      kycStatus,
      success: req.query.success || null,
      error: req.query.error || null
    });

  } catch (err) {
    console.error("KYC page error:", err);
    res.status(500).send("Error loading KYC page");
  }
});
// ENDS 

// REFERRAL ROUTE
router.get("/cds-cooperative/referral", async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect("/login");

  try {
    // --- Fetch user with referral population ---
    const user = await User.findById(req.user._id)
      .populate("referredUsers")
      .populate("account")
      .exec();

    if (!user) return res.redirect("/login");

    // --- Referral Program ---
    const referralCode = user.referralCode;

    const referralLink = `${req.protocol}://${req.get("host")}/onboard/club-de-star-cooperative?ref=${referralCode}`;

    const totalReferrals = user.referredUsers.length;

    // ₦5,000 per referral
    const referralEarning = totalReferrals * 5000;

    // Render referral page
    res.render("dashboard/user/referral", {
      user,
      referralCode,
      referralLink,
      totalReferrals,
      referralEarning,
      referredUsers: user.referredUsers,
    });

  } catch (err) {
    console.error("Referral route error:", err);
    res.redirect("/club-de-star-cooperative/dashboard");
  }
});
// ENDS 

// TERMS AND CONDITIONS ROUTE 
router.get("/cds-cooperative/memberContract", async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect("/login");

  try {
    // Fetch user + account + loans + referrals
    const user = await User.findById(req.user._id)
      .populate("loans")
      .populate("account")
      .populate("referredUsers")
      .exec();

    if (!user) return res.redirect("/login");

    // Merge role from req.user (already populated by Passport)
    user.role = req.user.role;

    // ── Fetch chairman's official signature, same as admin loan offer letter ──
    const chairmanRole = await Role.findOne({ name: /^chairman$/i }).select("_id");
    const chairman = chairmanRole
      ? await User.findOne({ role: chairmanRole._id }).select("firstName lastName officialSignature")
      : null;

    // Render the contract page
    res.render("dashboard/user/member-contract", {
      user,
      chairman
    });

  } catch (err) {
    console.error("Member Contract page error:", err);
    res.redirect("/cds-cooperative/dashboard");
  }
});
// ENDS 

// UPDATE NEXT OF KIN DETAILS
router.post('/update-next-of-kin', async (req, res) => {
  if (!req.isAuthenticated()) {
    return res.redirect('/login');
  }

  try {
    const user = await User.findById(req.user._id);
    if (!user) {
      return res.redirect('/cds-cooperative/profile');
    }

    // Ensure nextOfKin exists
    if (!user.nextOfKin) user.nextOfKin = {};

    // Update only fields that are sent in the form
    Object.keys(req.body).forEach(field => {
      if (req.body[field] !== undefined) {
        user.nextOfKin[field] = req.body[field];
      }
    });

    user.updatedAt = new Date();
    await user.save();

    return res.redirect('/cds-cooperative/profile');

  } catch (err) {
    console.error("Update Next of Kin error:", err);
    return res.redirect('/cds-cooperative/profile');
  }
});


// REPORT PAGE STARTS HERE 
// ══════════════════════════════════════════════════
//  REPORT ROUTES — paste these into your router file
// ══════════════════════════════════════════════════

// ── Financial Report (deposits, withdrawals, ROI) ──
router.get('/cds-cooperative/report', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.redirect('/login');

    const user = await User.findById(req.user._id)
      .populate({ path: 'account', populate: { path: 'accountType' } })
      .populate('loans')
      .exec();

    if (!user) return res.redirect('/login');

    const pendingGuarantorCount = user.guarantorRequests
      ? user.guarantorRequests.filter(r => r.status === 'pending').length : 0;

    // Fetch all transactions for this user
    // Replace 'Transaction' with your actual model name
    const transactions = await Transaction.find({ user: user._id })
      .sort({ createdAt: -1 })
      .lean();

    const accountBalance = user.account?.balance || 0;

    // ROI / pool data — reuse the same logic as your dashboard route
    const allMembersTotalSavings = await Account.aggregate([
      { $group: { _id: null, total: { $sum: '$balance' } } }
    ]).then(r => r[0]?.total || 0);

    const totalInterestCollected = await Transaction.aggregate([
      { $match: { type: 'roi' } },
      { $group: { _id: null, total: { $sum: '$amount' } } }
    ]).then(r => r[0]?.total || 0);

    const roiOperatingCharge = 20; // % — adjust to your setting
    const companyCharge      = totalInterestCollected * (roiOperatingCharge / 100);
    const netInterestForRoi  = totalInterestCollected - companyCharge;
    const sharePercentage    = allMembersTotalSavings > 0
      ? ((accountBalance / allMembersTotalSavings) * 100).toFixed(2) : 0;
    const interestRate       = user.account?.accountType?.loanInterestRate || 5;
    const monthlyROI         = netInterestForRoi * (parseFloat(sharePercentage) / 100);

    res.render('dashboard/user/report', {
      user,
      transactions,
      pendingGuarantorCount,
      accountBalance,
      monthlyROI,
      interestRate,
      sharePercentage,
      totalInterestCollected,
      netInterestForRoi,
      companyCharge,
      roiOperatingCharge,
    });
  } catch (err) {
    console.error('Financial report error:', err);
    res.status(500).send('Error loading financial report.');
  }
});


// ── Loan Report ──
router.get('/cds-cooperative/loan-report', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.redirect('/login');

    const user = await User.findById(req.user._id)
      .populate({ path: 'account', populate: { path: 'accountType' } })
      .populate('loans')
      .exec();

    if (!user) return res.redirect('/login');

    const pendingGuarantorCount = user.guarantorRequests
      ? user.guarantorRequests.filter(r => r.status === 'pending').length : 0;

    // All loans for this user (populated with duration/loanType if needed)
    const loans = await Loan.find({ user: user._id })
      .sort({ createdAt: -1 })
      .lean();

    const activeLoan = loans.find(l => l.status === 'active' || l.status === 'overdue') || null;

    // Repayment transactions linked to any of the user's loans
    // Replace 'LoanPayment' with your actual payment/transaction model
    const loanPayments = await Transaction.find({
      user: user._id,
      type: 'loan-repayment',
    }).sort({ createdAt: -1 }).lean();

    // Days until due for active loan
    let daysUntilDue = null;
    if (activeLoan && activeLoan.dueDate) {
      const diff = new Date(activeLoan.dueDate) - new Date();
      daysUntilDue = Math.ceil(diff / (1000 * 60 * 60 * 24));
    }

    const interestRate = user.account?.accountType?.loanInterestRate || 5;

    res.render('dashboard/user/loan-report', {
      user,
      loans,
      activeLoan,
      loanPayments,
      pendingGuarantorCount,
      interestRate,
      daysUntilDue,
    });
  } catch (err) {
    console.error('Loan report error:', err);
    res.status(500).send('Error loading loan report.');
  }
});

router.get("/cds-cooperative/polls/active", async (req, res) => {
  if (!req.isAuthenticated()) return res.status(401).json({ message: "Not authenticated." });

  try {
    const polls = await Poll.find({ status: "active" })
      .sort({ createdAt: -1 })
      .lean();

    const withUserVote = polls.map((p) => {
      const total = (p.supportCount || 0) + (p.againstCount || 0);
      const voteEntry = (p.votes || []).find(
        (v) => v.user.toString() === req.user._id.toString()
      );
      return {
        _id: p._id,
        title: p.title,
        description: p.description,
        closesAt: p.closesAt,
        supportCount: p.supportCount || 0,
        againstCount: p.againstCount || 0,
        totalVotes: total,
        supportPct: total > 0 ? Math.round(((p.supportCount || 0) / total) * 100) : 0,
        againstPct: total > 0 ? Math.round(((p.againstCount || 0) / total) * 100) : 0,
        userVote: voteEntry ? voteEntry.choice : null,
      };
    });

    res.json(withUserVote);
  } catch (err) {
    res.status(500).json({ message: "Could not load polls." });
  }
});

router.post("/cds-cooperative/polls/:id/vote", async (req, res) => {
  if (!req.isAuthenticated()) return res.status(401).json({ message: "Not authenticated." });

  const { choice } = req.body;
  if (!["support", "against"].includes(choice)) {
    return res.status(400).json({ message: "Invalid vote choice." });
  }

  try {
    const poll = await Poll.findById(req.params.id);
    if (!poll) return res.status(404).json({ message: "Poll not found." });

    if (poll.status !== "active") {
      return res.status(400).json({ message: "This poll is closed." });
    }
    if (poll.closesAt && new Date() > poll.closesAt) {
      return res.status(400).json({ message: "Voting on this poll has ended." });
    }

    const alreadyVoted = poll.votes.some(
      (v) => v.user.toString() === req.user._id.toString()
    );
    if (alreadyVoted) {
      return res.status(400).json({ message: "You have already voted on this poll." });
    }

    poll.votes.push({ user: req.user._id, choice });
    if (choice === "support") poll.supportCount += 1;
    else poll.againstCount += 1;

    await poll.save();

    const total = poll.supportCount + poll.againstCount;

    res.json({
      success: true,
      supportCount: poll.supportCount,
      againstCount: poll.againstCount,
      totalVotes: total,
      supportPct: total > 0 ? Math.round((poll.supportCount / total) * 100) : 0,
      againstPct: total > 0 ? Math.round((poll.againstCount / total) * 100) : 0,
      userVote: choice,
    });
  } catch (err) {
    console.error("Poll vote error:", err);
    res.status(400).json({ message: err.message || "Vote failed." });
  }
});

function notifAuth(req, res, next) {
  if (!req.isAuthenticated()) {
    return res.status(401).json({ success: false, message: "Not authenticated." });
  }
  next();
}

// Only notifications that belong to this member and haven't expired
function notifScope(userId) {
  return {
    recipient: userId,
    $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
  };
}

router.get("/api/notifications", notifAuth, async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
    const filter = notifScope(req.user._id);

    // Cursor paging: only items older than the last one the client already has
    if (req.query.before) {
      const before = new Date(req.query.before);
      if (!isNaN(before)) filter.createdAt = { $lt: before };
    }

    const [rows, unreadCount] = await Promise.all([
      Notification.find(filter)
        .select("title message type priority isRead readAt actionUrl createdAt")
        .sort({ createdAt: -1 })
        .limit(limit + 1)            // one extra row tells us if there is more
        .lean(),
      Notification.countDocuments({ ...notifScope(req.user._id), isRead: false }),
    ]);

    const hasMore = rows.length > limit;
    res.json({
      success: true,
      notifications: hasMore ? rows.slice(0, limit) : rows,
      unreadCount,
      hasMore,
    });
  } catch (err) {
    console.error("Notifications list error:", err);
    res.status(500).json({ success: false, message: "Could not load notifications." });
  }
});

// Declared before "/:id/read" so "read-all" is never mistaken for an id
router.patch("/api/notifications/read-all", notifAuth, async (req, res) => {
  try {
    const result = await Notification.updateMany(
      { recipient: req.user._id, isRead: false },
      { $set: { isRead: true, readAt: new Date() } }
    );
    res.json({ success: true, modified: result.modifiedCount });
  } catch (err) {
    console.error("Notifications read-all error:", err);
    res.status(500).json({ success: false, message: "Could not update notifications." });
  }
});

router.patch("/api/notifications/:id/read", notifAuth, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: "Invalid id." });
    }
    // Scoped to the owner, so one member can never touch another's notifications.
    // Idempotent: already-read or missing both return success.
    const updated = await Notification.findOneAndUpdate(
      { _id: req.params.id, recipient: req.user._id, isRead: false },
      { $set: { isRead: true, readAt: new Date() } },
      { new: true }
    ).select("_id");
    res.json({ success: true, updated: !!updated });
  } catch (err) {
    console.error("Notification read error:", err);
    res.status(500).json({ success: false, message: "Could not update notification." });
  }
});


module.exports = router;