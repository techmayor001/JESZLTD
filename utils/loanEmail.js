const { fmt, fmtDate, esc, row, shell, sendBrevo } = require("./mailBase");

// Edit this wording to match your actual guarantee agreement.
const GUARANTOR_RISK =
  "If the borrower does not repay by the due date, the cooperative may hold you responsible " +
  "for the outstanding balance as guarantor, and you will not be able to withdraw your full " +
  "savings while this loan remains active.";

async function sendRolloverApprovedEmail({
  email, firstName, membershipID,
  previousBalance, interestPaid, penaltyPaid, rolloverFee,
  newPrincipal, newInterestRate, newTotalRepay, newDueDate,
  reference, dashboardUrl,
}) {
  await sendBrevo({
    to: email,
    subject: "✅ Loan Rollover Approved — Club De Stars",
    html: shell({
      theme: "green",
      title: "✅ Loan Rollover Approved",
      intro: `Hi ${esc(firstName || "there")}, your loan rollover${membershipID ? ` (Membership ID: ${esc(membershipID)})` : ""} has been approved. Your new repayment terms are below.`,
      highlight: { label: "New Total Repayable", value: `₦${fmt(newTotalRepay)}` },
      rows: [
        previousBalance != null ? row("Previous Balance", `₦${fmt(previousBalance)}`) : "",
        interestPaid > 0 ? row("Interest Paid", `₦${fmt(interestPaid)}`) : "",
        penaltyPaid > 0 ? row("Penalty Cleared", `₦${fmt(penaltyPaid)}`) : "",
        rolloverFee > 0 ? row("Rollover Fee Added", `₦${fmt(rolloverFee)}`) : "",
        newPrincipal != null ? row("New Principal", `₦${fmt(newPrincipal)}`) : "",
        newInterestRate != null ? row("Interest Rate", `${newInterestRate}%`) : "",
        row("New Due Date", fmtDate(newDueDate)),
        reference ? row("Reference", reference) : "",
      ],
      button: dashboardUrl ? { url: dashboardUrl, label: "View Dashboard" } : undefined,
    }),
  });
}

async function sendGuarantorLoanNotice({
  email, fullName, kind, borrowerName,
  loanAmount, interestRate, totalRepay, dueDate,
}) {
  const isRollover = kind === "rollover";
  await sendBrevo({
    to: email,
    subject: isRollover
      ? `Loan rolled over: you are still guarantor for ${borrowerName}`
      : `Loan approved: you are guarantor for ${borrowerName}`,
    html: shell({
      theme: "blue",
      title: isRollover ? "Loan Rolled Over — Your Guarantee Continues" : "Loan Approved — Your Guarantee Is Active",
      intro: isRollover
        ? `Hi ${esc(fullName || "there")}, the loan of <strong>${esc(borrowerName)}</strong> that you guaranteed has been rolled over. Your guarantee carries over to the new balance and due date below.`
        : `Hi ${esc(fullName || "there")}, the loan of <strong>${esc(borrowerName)}</strong> that you guaranteed has been approved and disbursed.`,
      highlight: { label: "Total Repayable", value: `₦${fmt(totalRepay)}` },
      rows: [
        row("Borrower", borrowerName),
        loanAmount != null ? row("Loan Amount", `₦${fmt(loanAmount)}`) : "",
        interestRate != null ? row("Interest Rate", `${interestRate}%`) : "",
        row("Due Date", fmtDate(dueDate)),
      ],
      notice: `<strong>⚠️ Your risk as guarantor:</strong> ${GUARANTOR_RISK} Please encourage the borrower to repay on time.`,
    }),
  });
}

// Member guarantors (populated User docs) + accepted external guarantors
function collectGuarantors(loan) {
  const out = [];
  for (const g of loan.guarantors || []) {
    const u = g.guarantor;
    if (u && u.email) out.push({ email: u.email, name: `${u.firstName || ""} ${u.lastName || ""}`.trim() });
  }
  for (const g of loan.external?.externalGuarantors || []) {
    if (g.email && g.status === "accepted") out.push({ email: g.email, name: g.fullName });
  }
  return out;
}

async function notifyGuarantors(loan, details) {
  const list = collectGuarantors(loan);
  const results = await Promise.allSettled(
    list.map((g) => sendGuarantorLoanNotice({ ...details, email: g.email, fullName: g.name }))
  );
  results.forEach((r, i) => {
    if (r.status === "rejected") console.error(`Guarantor email failed (${list[i].email}):`, r.reason);
  });
}

module.exports = { sendRolloverApprovedEmail, sendGuarantorLoanNotice, notifyGuarantors };