const { fmt, row, shell, sendBrevo } = require("./mailBase");

const ADMIN_NOTIFY_EMAIL = process.env.ADMIN_NOTIFY_EMAIL || "info@clubdestarscoop.org";

async function sendAdminLoanRequestAlert({
  memberName, membershipID, memberEmail,
  amount, interestRate, interestAmount, totalRepay,
  durationLabel, guarantorNames = [], loanId, reviewUrl,
}) {
  await sendBrevo({
    to: ADMIN_NOTIFY_EMAIL,
    subject: `🕒 New Loan Request — ₦${fmt(amount)} from ${memberName}`,
    html: shell({
      theme: "amber",
      subtitle: "Admin Notification",
      title: "🕒 Loan Awaiting Review",
      intro: "A member has applied for a loan. Guarantors must accept before it can be approved.",
      highlight: { label: "Amount Requested", value: `₦${fmt(amount)}` },
      rows: [
        row("Member", memberName),
        row("Membership ID", membershipID || "N/A"),
        row("Email", memberEmail),
        row("Duration", durationLabel),
        row("Interest Rate", `${interestRate}%`),
        row("Interest Amount", `₦${fmt(interestAmount)}`),
        row("Total Repayable", `₦${fmt(totalRepay)}`),
        row("Guarantors", guarantorNames.join(", ") || "—"),
        row("Loan Ref", String(loanId).slice(-8).toUpperCase()),
      ],
      button: { url: reviewUrl, label: "Review Loan" },
    }),
  });
}

async function sendAdminRolloverRequestAlert({
  memberName, membershipID, memberEmail, loanId,
  principal, outstanding, interestPaid, penaltyPaid, totalPaid,
  paymentMethod, payerName, reference,
  newInterestRate, newTotalRepay, reviewUrl,
}) {
  await sendBrevo({
    to: ADMIN_NOTIFY_EMAIL,
    subject: `🔁 New Rollover Request — ₦${fmt(totalPaid)} from ${memberName}`,
    html: shell({
      theme: "amber",
      subtitle: "Admin Notification",
      title: "🔁 Rollover Awaiting Approval",
      intro: "A member has requested a loan rollover and submitted payment. Confirm the payment, then approve to create the new loan.",
      highlight: { label: "Rollover Payment", value: `₦${fmt(totalPaid)}` },
      rows: [
        row("Member", memberName),
        row("Membership ID", membershipID || "N/A"),
        row("Email", memberEmail),
        row("Loan Ref", String(loanId).slice(-8).toUpperCase()),
        row("Current Principal", `₦${fmt(principal)}`),
        row("Outstanding Balance", `₦${fmt(outstanding)}`),
        row("Interest Paid", `₦${fmt(interestPaid)}`),
        penaltyPaid > 0 ? row("Penalty Paid", `₦${fmt(penaltyPaid)}`) : "",
        row("New Interest Rate", `${newInterestRate}%`),
        row("New Total Repayable", `₦${fmt(newTotalRepay)}`),
        row("Payment Method", paymentMethod),
        payerName ? row("Payer Name", payerName) : "",
        row("Reference", reference),
      ],
      button: { url: reviewUrl, label: "Review Rollover" },
    }),
  });
}

module.exports = { sendAdminLoanRequestAlert, sendAdminRolloverRequestAlert };