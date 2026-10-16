const fmt = (n) =>
  Number(n || 0).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const escapeHtml = (s = "") =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const ADMIN_NOTIFY_EMAIL = process.env.ADMIN_NOTIFY_EMAIL || "info@clubdestarscoop.org";

async function sendAdminWithdrawalAlert({
  memberName,
  membershipID,
  memberEmail,
  amount,
  netAmount,
  penaltyAmount = 0,
  penaltyRate = 0,
  type,
  source,
  bankName,
  accountName,
  accountNumber,
  willDeactivate = false,
  reference,
  reviewUrl,
}) {
  const date = new Date().toLocaleString("en-NG", {
    day: "numeric", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });

  const typeLabel   = type === "ondemand" ? "On-demand" : "Regular";
  const sourceLabel = source === "both" ? "Balance + ROI" : source === "roi" ? "ROI" : "Savings Balance";

  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "api-key": process.env.BREVO_API_KEY,
    },
    body: JSON.stringify({
      sender: {
        name: process.env.BREVO_SENDER_NAME || "Club De Stars Cooperative",
        email: process.env.BREVO_SENDER_EMAIL,
      },
      to: [{ email: ADMIN_NOTIFY_EMAIL }],
      subject: `🕒 New Withdrawal Request — ₦${fmt(amount)} from ${memberName}`,
      htmlContent: `
        <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;background:#f8fafc;">
          <div style="background:linear-gradient(135deg,#b91c1c,#ef4444);border-radius:16px;padding:28px;text-align:center;">
            <h1 style="color:#fff;font-size:20px;margin:0;">CLUB DE STARS</h1>
            <p style="color:#fee2e2;font-size:12px;margin:4px 0 0;">Admin Notification</p>
          </div>
          <div style="background:#fff;border-radius:16px;padding:28px;margin-top:16px;box-shadow:0 1px 3px rgba(0,0,0,0.1);">
            <h2 style="color:#111827;font-size:18px;margin:0 0 12px;">🕒 Withdrawal Awaiting Approval</h2>
            <p style="color:#4b5563;font-size:14px;line-height:1.6;">
              A member has requested a withdrawal. The amount has already been deducted from their account and will be refunded if you reject it.
            </p>
            <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:10px;padding:18px;margin:20px 0;text-align:center;">
              <p style="color:#6b7280;font-size:12px;margin:0 0 4px;text-transform:uppercase;letter-spacing:.05em;">Amount Requested</p>
              <p style="color:#b91c1c;font-size:28px;font-weight:800;margin:0;">₦${fmt(amount)}</p>
            </div>
            <table style="width:100%;font-size:13px;color:#374151;border-collapse:collapse;">
              <tr><td style="padding:6px 0;">Member</td><td style="text-align:right;font-weight:700;">${escapeHtml(memberName)}</td></tr>
              <tr><td style="padding:6px 0;">Membership ID</td><td style="text-align:right;font-weight:700;">${escapeHtml(membershipID || "N/A")}</td></tr>
              <tr><td style="padding:6px 0;">Email</td><td style="text-align:right;font-weight:700;">${escapeHtml(memberEmail)}</td></tr>
              <tr><td style="padding:6px 0;">Type</td><td style="text-align:right;font-weight:700;">${typeLabel}</td></tr>
              <tr><td style="padding:6px 0;">Source</td><td style="text-align:right;font-weight:700;">${sourceLabel}</td></tr>
              ${penaltyAmount > 0 ? `<tr><td style="padding:6px 0;">Fee (${penaltyRate}%)</td><td style="text-align:right;font-weight:700;">₦${fmt(penaltyAmount)}</td></tr>` : ""}
              <tr><td style="padding:6px 0;">Net Payout</td><td style="text-align:right;font-weight:700;color:#b91c1c;">₦${fmt(netAmount)}</td></tr>
              <tr><td style="padding:6px 0;">Bank</td><td style="text-align:right;font-weight:700;">${escapeHtml(bankName)}</td></tr>
              <tr><td style="padding:6px 0;">Account Name</td><td style="text-align:right;font-weight:700;">${escapeHtml(accountName)}</td></tr>
              <tr><td style="padding:6px 0;">Account Number</td><td style="text-align:right;font-weight:700;">${escapeHtml(accountNumber)}</td></tr>
              <tr><td style="padding:6px 0;">Reference</td><td style="text-align:right;font-weight:700;font-size:12px;">${escapeHtml(reference)}</td></tr>
              <tr><td style="padding:6px 0;">Submitted</td><td style="text-align:right;font-weight:700;">${date}</td></tr>
            </table>
            ${willDeactivate ? `
            <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:12px;margin-top:16px;font-size:12px;color:#92400e;">
              ⚠️ Approving this will deactivate the member's account (balance falls below ₦10,000).
            </div>` : ""}
            <div style="text-align:center;margin:24px 0 0;">
              <a href="${reviewUrl}" style="display:inline-block;background:#b91c1c;color:#fff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 28px;border-radius:8px;">
                Review Withdrawal
              </a>
            </div>
          </div>
          <p style="text-align:center;color:#9ca3af;font-size:11px;margin-top:16px;">
            Club De Stars Multipurpose Cooperative Society Ltd · Powered by JESZ LTD
          </p>
        </div>
      `,
    }),
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Brevo withdrawal alert failed: ${res.status} ${errBody}`);
  }
}

module.exports = { sendAdminWithdrawalAlert };