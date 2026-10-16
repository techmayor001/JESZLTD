const express = require("express");
const router = express.Router();
const Payment = require("../models/Payment");
const Account = require("../models/Account");
const User = require("../models/User");
const Transaction = require("../models/Transaction");
const MemberType = require("../models/MemberType");
const Loan = require("../models/Loan");
const CompanyLedger = require("../models/CompanyLedger");
const ExtraCharge = require("../models/ExtraCharge");
const { sendDepositSuccessEmail } = require("../utils/depositEmail");
const {sendAdminDepositAlert } = require("../utils/depositAdmin");
const Notification = require("../models/Notification");

async function notifyDeposit({ userId, success, amount, reference, transactionId, underpaid = false }) {
  try {
    const naira = `₦${Number(amount).toLocaleString("en-NG")}`;

    let title, message, priority;
    if (success) {
      title    = "Deposit successful";
      message  = `Your deposit of ${naira} was successful and has been added to your savings. Ref: ${reference}`;
      priority = "normal";
    } else if (underpaid) {
      title    = "Deposit not credited";
      message  = `We received a payment for your ${naira} deposit, but it was less than the amount expected, so it was not credited. Please contact support with Ref: ${reference}`;
      priority = "high";
    } else {
      title    = "Deposit unsuccessful";
      message  = `Your deposit of ${naira} was not completed and no money was added to your savings. Please try again. Ref: ${reference}`;
      priority = "high";
    }

    await Notification.create({
      recipient:    userId,
      title,
      message,
      type:         "deposit",
      priority,
      relatedModel: transactionId ? "Transaction" : null,
      relatedId:    transactionId || null,
      actionUrl:    "/cds-cooperative/transaction",
      metadata:     { amount, reference, status: success ? "successful" : "failed" },
    });
  } catch (err) {
    console.error("Deposit notification failed:", err);
  }
}


router.post("/deposit/init", async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ status: false, message: "You must be logged in to make a deposit." });
    }

    const { amount } = req.body;
    const user = req.user;

    const depositAmount = Number(amount);
    if (!depositAmount || !isFinite(depositAmount) || depositAmount <= 0) {
      return res.status(400).json({ status: false, message: "Invalid amount entered." });
    }

    // No fee added here. Paystack adds its own processing fee at checkout
    // (dashboard setting: customer bears fees).
    const paystackRes = await fetch("https://api.paystack.co/transaction/initialize", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: user.email,
        amount: Math.round(depositAmount * 100), // kobo
        metadata: { userId: user._id, type: "deposit", depositAmount },
        callback_url: `${process.env.BASE_URL}/deposit/verify`,
      }),
    });

    const data = await paystackRes.json();
    if (!data.status || !data.data) {
      console.error("Paystack rejected the request:", data);
      throw new Error(data.message || "Failed to initialize payment with Paystack.");
    }

    await Payment.create({
      user:        user._id,
      email:       user.email,
      amount:      depositAmount, // naira credited to the member's savings
      reference:   data.data.reference,
      status:      "pending",
      paymentType: "deposit",
    });

    res.json({
      status:            true,
      authorization_url: data.data.authorization_url,
      depositAmount,
    });

  } catch (err) {
    console.error("Deposit initialization error:", err);
    res.status(500).json({ status: false, message: "Error initializing deposit." });
  }
});


router.get("/deposit/verify", async (req, res) => {
  const { reference } = req.query;
  if (!reference) return res.redirect("/cds-cooperative/dashboard?deposit=failed");

  try {
    const payment = await Payment.findOne({ reference }).populate("user");
    if (!payment) return res.redirect("/cds-cooperative/dashboard?deposit=not-found");

    // ── Guard: already processed ──────────────────────────────────────────
    if (payment.status === "paid") {
      return res.redirect("/cds-cooperative/dashboard?deposit=success");
    }

    const verifyRes = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
      headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` },
    });

    const data = await verifyRes.json();
    if (!data.status || !data.data) {
      return res.redirect("/cds-cooperative/dashboard?deposit=failed");
    }

    const transaction  = data.data;
    const paidKobo     = Number(transaction.amount || 0);
    const expectedKobo = Math.round(payment.amount * 100);

    const paystackSuccess = transaction.status === "success";
    const isSuccess       = paystackSuccess && paidKobo >= expectedKobo;
    const underpaid       = paystackSuccess && !isSuccess;

    if (underpaid) {
      console.warn(`⚠️ Underpaid deposit ${reference}: paid ${paidKobo} kobo, expected ${expectedKobo}`);
    }

    // ── FAILED ────────────────────────────────────────────────────────────
    if (!isSuccess) {
      const failed = await Payment.findOneAndUpdate(
        { reference, status: { $nin: ["paid", "failed"] } },
        { status: "failed", paystackResponse: transaction }
      );

      // Only log + notify once (not on every page refresh)
      if (failed) {
        const failedTx = await Transaction.create({
          user:        payment.user._id,
          type:        "deposit",
          amount:      payment.amount,
          description: `Deposit Failed (Ref: ${reference})`,
          reference,
          method:      "Paystack",
          status:      "failed",
        });

        await notifyDeposit({
          userId:        payment.user._id,
          success:       false,
          underpaid,
          amount:        payment.amount,
          reference,
          transactionId: failedTx._id,
        });
      }

      return res.redirect("/cds-cooperative/dashboard?deposit=failed");
    }

    // ── SUCCESS: atomically claim the payment so it can only be credited once ──
    const claimed = await Payment.findOneAndUpdate(
      { reference, status: { $ne: "paid" } },
      { status: "paid", paystackResponse: transaction },
      { new: true }
    );

    if (!claimed) {
      return res.redirect("/cds-cooperative/dashboard?deposit=success");
    }

    const depositAmount = payment.amount;

    let account = await Account.findOneAndUpdate(
      { ownerType: "User", ownerId: payment.user._id },
      { $inc: { balance: depositAmount } },
      { new: true }
    );

    if (!account) {
      const defaultMemberType = await MemberType.findOne({ isDefault: true });
      account = await Account.create({
        ownerType:       "User",
        ownerId:         payment.user._id,
        accountType:     defaultMemberType?._id,
        balance:         depositAmount,
        accumulativeROI: 0,
      });
    }

    const successTx = await Transaction.create({
      user:        payment.user._id,
      type:        "deposit",
      amount:      depositAmount,
      description: `Deposit via Paystack (Ref: ${reference})`,
      reference,
      method:      "Paystack",
      status:      "successful",
    });

    // ── In-app notification (never blocks the redirect) ──
    await notifyDeposit({
      userId:        payment.user._id,
      success:       true,
      amount:        depositAmount,
      reference,
      transactionId: successTx._id,
    });

    // ── Success email (never blocks the redirect) ──
    try {
      await sendDepositSuccessEmail({
        email:        payment.user.email,
        firstName:    payment.user.firstName,
        amount:       depositAmount,
        newBalance:   account.balance,
        reference,
        method:       "Paystack",
        fee:          Math.max(0, parseFloat(((paidKobo - expectedKobo) / 100).toFixed(2))),
        dashboardUrl: process.env.DASHBOARD_URL || `${process.env.BASE_URL}/cds-cooperative/dashboard`,
      });
    } catch (mailErr) {
      console.error("Deposit success email failed:", mailErr);
    }

    return res.redirect("/cds-cooperative/dashboard?deposit=success");

  } catch (err) {
    console.error("Deposit verification error:", err);
    res.redirect("/cds-cooperative/dashboard?deposit=failed");
  }
});


router.post("/deposit/cooperative", async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const user = req.user;
    const { coopAmount, source, payeeName } = req.body;
    const amount = Number(coopAmount);

    if (!amount || isNaN(amount) || amount <= 0) {
      return res.status(400).json({ success: false, message: "Invalid deposit amount." });
    }

    if (source === "no" && !payeeName?.trim()) {
      return res.status(400).json({ success: false, message: "Payer name is required." });
    }

    const reference = `DEPOSIT-${Date.now()}-${Math.floor(Math.random() * 100000)}`;

    await Payment.create({
      user: user._id,
      email: user.email,
      amount,
      reference,
      payeeName: source === "no" ? payeeName.trim() : null,
      status: "pending",
    });

    await Transaction.create({
      user: user._id,
      type: "deposit",
      amount,
      description: "Cooperative Deposit (Pending Approval)",
      reference,
      method: "Cooperative",
      status: "pending",
    });

    // ── Notify admin inbox (never blocks the request) ──
    try {
      await sendAdminDepositAlert({
        memberName:   `${user.firstName} ${user.lastName}`,
        membershipID: user.membershipID,
        memberEmail:  user.email,
        amount,
        reference,
        payerName:    source === "no" ? payeeName.trim() : null,
        reviewUrl:    `${process.env.BASE_URL}/admin/manage-deposit`,
      });
    } catch (mailErr) {
      console.error("Admin deposit alert failed:", mailErr);
    }

    console.log(`🕒 Cooperative deposit pending: ₦${amount} — ${user.email}`);

    return res.status(200).json({ success: true, message: "Deposit submitted." });

  } catch (err) {
    console.error("Cooperative deposit error:", err);
    return res.status(500).json({ success: false, message: "Server error. Please try again." });
  }
});



router.post("/loan/payment", async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ status: false, message: "You must be logged in to make a deposit." });
    }

    const { amount, loanId } = req.body;
    const user = req.user;

    if (!amount || amount <= 0) {
      return res.status(400).json({ status: false, message: "Invalid amount entered." });
    }

    if (!loanId) {
      return res.status(400).json({ status: false, message: "Loan ID is required." });
    }

    // ── Fetch loan and enforce ceiling BEFORE initializing Paystack ──────────
    const loan = await Loan.findOne({
      _id:    loanId,
      user:   user._id,
      status: { $in: ["approved", "overdue"] }
    });

    if (!loan) {
      return res.status(404).json({ status: false, message: "Loan not found or inactive." });
    }

    // Total owed = principal + interest + any outstanding penalty, all together
    const totalOwed = Number(loan.outstandingBalance || loan.totalRepay || 0);
    const requestedAmount = Number(amount);

    if (requestedAmount > totalOwed) {
      return res.status(400).json({
        status: false,
        message: `The amount entered (₦${requestedAmount.toLocaleString()}) is more than your total amount owed (₦${totalOwed.toLocaleString()}, including principal, interest, and any penalty). Please check the figure and try again.`
      });
    }

    const paystackRes = await fetch("https://api.paystack.co/transaction/initialize", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: user.email,
        amount: requestedAmount * 100,
        metadata: { userId: user._id, loanId, amount: requestedAmount * 100, type: "loan repayment" },
        callback_url: `${process.env.BASE_URL}/loan/verify`,
      }),
    });

  const data = await paystackRes.json();
if (!data.status || !data.data) {
  console.error("Paystack rejected the request:", data);
  throw new Error(data.message || "Failed to initialize payment with Paystack.");
}

    res.json({ status: true, authorization_url: data.data.authorization_url });
  } catch (err) {
    console.error("Loan payment initialization error:", err);
    res.status(500).json({ status: false, message: "Error initializing loan payment." });
  }
});


router.get("/loan/verify", async (req, res) => {
  const { reference } = req.query;

  if (!reference)
    return res.redirect("/cds-cooperative/dashboard?loan=failed");

  try {

    // ===== VERIFY PAYSTACK =====
    const verifyRes = await fetch(
      `https://api.paystack.co/transaction/verify/${reference}`,
      { headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` } }
    );

    const data = await verifyRes.json();

    if (!data.status || !data.data || data.data.status !== "success")
      return res.redirect("/cds-cooperative/dashboard?loan=failed");

    const existingPayment = await Payment.findOne({ reference });
    if (existingPayment)
      return res.redirect("/cds-cooperative/dashboard?loan=success");

    const { userId, loanId, amount: metaAmount } = data.data.metadata || {};
    if (!userId || !loanId || !metaAmount)
      return res.redirect("/cds-cooperative/dashboard?loan=failed");

    const payment = await Payment.create({
      user: userId,
      email: data.data.customer?.email,
      loanId,
      amount: metaAmount,
      reference,
      status: "paid",
      paystackResponse: data.data,
    });

    await payment.populate("user");

    // ===== FETCH LOAN =====
    const loan = await Loan.findOne({
      _id:  payment.loanId,
      user: payment.user._id,
    });

    if (!loan)
      return res.redirect("/cds-cooperative/dashboard?loan=not-found");

    const paidAmount = payment.amount / 100;

    const owedPenalty = Number(loan.totalPenalty || 0);
    const totalOwedAtPaymentTime = parseFloat((loan.totalRepay + owedPenalty).toFixed(2));

    const loanPortion    = Math.min(paidAmount, loan.totalRepay);
    const penaltyPortion = Math.min(
      parseFloat((paidAmount - loanPortion).toFixed(2)),
      owedPenalty
    );
    const overpaidAmount = parseFloat((paidAmount - loanPortion - penaltyPortion).toFixed(2));

    // Reduce balances
    loan.totalRepay         = parseFloat((loan.totalRepay - loanPortion).toFixed(2));
    loan.outstandingBalance = Math.max(parseFloat(((loan.outstandingBalance || 0) - loanPortion - penaltyPortion).toFixed(2)), 0);
    loan.paidAmount         = parseFloat(((loan.paidAmount || 0) + loanPortion).toFixed(2));
    loan.amount              = Math.max(parseFloat(((loan.amount || 0) - loanPortion).toFixed(2)), 0);
    loan.totalPenalty       = Math.max(parseFloat((owedPenalty - penaltyPortion).toFixed(2)), 0);

    // ── Flag any genuine overpayment for admin review — do NOT auto-credit it anywhere ──
    if (overpaidAmount > 0) {
      loan.overpaymentFlag = true;
      loan.overpaymentAmount = parseFloat(((loan.overpaymentAmount || 0) + overpaidAmount).toFixed(2));

      await AdminActionLog.create({
        admin:       null,
        adminRole:   "system",
        actionType:  "loan_overpayment_detected",
        targetUser:  payment.user._id,
        targetModel: "Loan",
        targetId:    loan._id,
        description: `Member ${payment.user.firstName} ${payment.user.lastName} paid ₦${paidAmount.toLocaleString()} against a total owed of ₦${totalOwedAtPaymentTime.toLocaleString()} — excess of ₦${overpaidAmount.toLocaleString()} requires manual review.`,
        status: "flagged",
        meta: { reference, paidAmount, totalOwedAtPaymentTime, overpaidAmount }
      });

      console.warn(
        `⚠️ Overpayment detected → ₦${overpaidAmount} on Loan ${loan._id} by ${payment.user.email}. Flagged for admin review, not auto-credited.`
      );
    }

    // =========================================================
    // COMPANY LEDGER — loan portion only (base repayment)
    // =========================================================

    const existingLedger = await CompanyLedger.findOne({
      "meta.reference": reference,
      type:             "loan_repayment",
    });

    if (!existingLedger) {
      await CompanyLedger.create({
        type:        "loan_repayment",
        amount:      loanPortion,
        direction:   "in",
        relatedUser: payment.user._id,
        relatedLoan: loan._id,
        description: "Loan repayment via Paystack",
        meta:        { reference }
      });
    }

    await Transaction.create({
      user:        payment.user._id,
      type:        "loan_payment",
      amount:      loanPortion,
      reference,
      method:      "Paystack",
      status:      "successful",
      description: "Loan repayment"
    });

    // =========================================================
    // FULLY CLEARED → record penalty portion separately
    // (only the amount actually owed as penalty — never inflated
    // by leftover overpayment)
    // =========================================================

    if (loan.totalRepay === 0) {

      if (penaltyPortion > 0) {

        const extraCharge = await ExtraCharge.create({
          member:      payment.user._id,
          chargeType:  "loan-penalty",
          amount:      penaltyPortion,
          relatedLoan: loan._id,
          reason:      "Overdue penalty settlement",
          status:      "paid",
          paidAt:      new Date(),
        });

        await CompanyLedger.create({
          type:        "penalty_income",
          amount:      penaltyPortion,
          direction:   "in",
          relatedLoan: loan._id,
          relatedUser: payment.user._id,
          description: "Penalty income from cleared loan",
          meta:        { extraChargeId: extraCharge._id }
        });
      }

      loan.status    = "paid";
      loan.paidAt    = new Date();
      loan.updatedAt = new Date();
      await loan.save();

      await Transaction.create({
        user:        payment.user._id,
        type:        "loan_payment",
        amount:      0,
        description: "Loan fully cleared",
        method:      "system",
        status:      "successful",
      });

      return res.redirect("/cds-cooperative/dashboard?loan=cleared");
    }

    // ===== PARTIAL PAYMENT =====
    await loan.save();
    return res.redirect("/cds-cooperative/dashboard?loan=success");

  } catch (err) {
    console.error("Loan verification error:", err);
    return res.redirect("/cds-cooperative/dashboard?loan=failed");
  }
});

router.post("/loan/payment/manual", async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const user = req.user;
    const { loanId, amount, payerName } = req.body;

    // ── Validation ───────────────────────────────────────────────────────────
    if (!loanId) {
      return res.status(400).json({ message: "Loan is required" });
    }

    const paymentAmount = Math.round(Number(amount));
    if (!paymentAmount || isNaN(paymentAmount) || paymentAmount <= 0) {
      return res.status(400).json({ message: "Invalid amount" });
    }

    if (payerName && !payerName.trim()) {
      return res.status(400).json({ message: "Invalid payer name" });
    }

    // ── Loan lookup ──────────────────────────────────────────────────────────
    // Try member loan first (original behaviour)

    let loan = await Loan.findOne({
      _id: loanId,
      user: user._id,
      status: { $in: ["approved", "overdue"] }
    });

    let isExternal = false;

    if (!loan) {
      // External loans have no 'user' field; they can be approved OR overdue.
      // Populate initiatedBy so we can use the admin's _id and email to
      // satisfy the Payment schema's required user/email fields.
      loan = await Loan.findOne({
        _id:      loanId,
        external: { $exists: true },
        status:   { $in: ["approved", "overdue"] }
      }).populate({ path: "initiatedBy", model: "User", select: "_id email firstName lastName" });
      if (loan) isExternal = true;
    }

    if (!loan) {
      return res.status(404).json({ message: "Loan not found or inactive" });
    }

    // ── Reference ────────────────────────────────────────────────────────────
    const reference = `LOAN-MANUAL-${Date.now()}-${Math.floor(Math.random() * 100000)}`;

    // ── Payment record ───────────────────────────────────────────────────────
    // Both branches store 'loanId' (for the approval route's isLoanPayment check)
    // as well as 'loan' (so the approval route can populate the full loan doc).
    if (isExternal) {
      // Use the admin who initiated the loan to satisfy user/email required fields.
      // This keeps the Payment schema unchanged and ties the record to the
      // correct admin for the approval flow.
      const initiator = loan.initiatedBy;
      if (!initiator) {
        return res.status(400).json({ message: "Loan has no initiating admin — cannot record payment." });
      }

      await Payment.create({
        user:      initiator._id,            // admin who issued the loan
        email:     initiator.email,          // their email satisfies required field
        loan:      loan._id,
        loanId:    loan._id,
        amount:    paymentAmount,
        reference,
        payeeName: payerName?.trim() || loan.external.borrowerName,
        paidBy:    user._id,                 // admin currently recording the payment
        status:    "pending"
      });

      await Transaction.create({
        user:        initiator._id,
        type:        "loan_payment",
        amount:      paymentAmount,
        description: `External loan repayment – ${loan.external.borrowerName} (Pending approval)`,
        reference,
        method:      "Manual",
        status:      "pending"
      });

      console.log(
        `🕒 External loan repayment pending → ₦${paymentAmount} | Loan ${loan._id} | ${loan.external.borrowerName} | Recorded by: ${user.email}`
      );
    } else {
      // Member loan — original behaviour, unchanged
      await Payment.create({
        user:      user._id,
        email:     user.email,
        loan:      loan._id,
        loanId:    loan._id,
        amount:    paymentAmount,
        reference,
        payeeName: payerName?.trim() || null,
        status:    "pending"
      });

      await Transaction.create({
        user:        user._id,
        type:        "loan_payment",
        amount:      paymentAmount,
        description: "Manual loan repayment (Pending approval)",
        reference,
        method:      "Manual",
        status:      "pending"
      });

      console.log(
        `🕒 Manual loan repayment pending → ₦${paymentAmount} | Loan ${loan._id} | ${user.email}`
      );
    }

    return res.status(200).json({
      status:  true,
      message: "Loan repayment submitted for admin approval"
    });

  } catch (err) {
    console.error("Manual loan repayment error:", err);
    return res.status(500).json({ message: "Server error" });
  }
});

module.exports = router;
