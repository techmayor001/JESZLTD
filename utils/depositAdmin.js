const fmt = (n) =>
  Number(n || 0).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const escapeHtml = (s = "") =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const ADMIN_NOTIFY_EMAIL = process.env.ADMIN_NOTIFY_EMAIL || "info@clubdestarscoop.org";

async function sendAdminDepositAlert({
  memberName,
  membershipID,
  memberEmail,
  amount,
  reference,
  payerName,
  method = "Cooperative / Bank Transfer",
  reviewUrl,
}) {
  const date = new Date().toLocaleString("en-NG", {
    day: "numeric", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });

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
      subject: `🕒 New Deposit Request — ₦${fmt(amount)} from ${memberName}`,
      htmlContent: `
        <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;background:#f8fafc;">
          <div style="background:linear-gradient(135deg,#b45309,#f59e0b);border-radius:16px;padding:28px;text-align:center;">
            <h1 style="color:#fff;font-size:20px;margin:0;">CLUB DE STARS</h1>
            <p style="color:#fef3c7;font-size:12px;margin:4px 0 0;">Admin Notification</p>
          </div>
          <div style="background:#fff;border-radius:16px;padding:28px;margin-top:16px;box-shadow:0 1px 3px rgba(0,0,0,0.1);">
            <h2 style="color:#111827;font-size:18px;margin:0 0 12px;">🕒 Deposit Awaiting Approval</h2>
            <p style="color:#4b5563;font-size:14px;line-height:1.6;">
              A member has submitted a deposit request. Please confirm the funds and approve or reject it.
            </p>
            <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:18px;margin:20px 0;text-align:center;">
              <p style="color:#6b7280;font-size:12px;margin:0 0 4px;text-transform:uppercase;letter-spacing:.05em;">Amount Expected</p>
              <p style="color:#b45309;font-size:28px;font-weight:800;margin:0;">₦${fmt(amount)}</p>
            </div>
            <table style="width:100%;font-size:13px;color:#374151;border-collapse:collapse;">
              <tr><td style="padding:6px 0;">Member</td><td style="text-align:right;font-weight:700;">${escapeHtml(memberName)}</td></tr>
              <tr><td style="padding:6px 0;">Membership ID</td><td style="text-align:right;font-weight:700;">${escapeHtml(membershipID || "N/A")}</td></tr>
              <tr><td style="padding:6px 0;">Email</td><td style="text-align:right;font-weight:700;">${escapeHtml(memberEmail)}</td></tr>
              ${payerName ? `<tr><td style="padding:6px 0;">Payer Name</td><td style="text-align:right;font-weight:700;">${escapeHtml(payerName)}</td></tr>` : ""}
              <tr><td style="padding:6px 0;">Method</td><td style="text-align:right;font-weight:700;">${escapeHtml(method)}</td></tr>
              <tr><td style="padding:6px 0;">Reference</td><td style="text-align:right;font-weight:700;font-size:12px;">${escapeHtml(reference)}</td></tr>
              <tr><td style="padding:6px 0;">Submitted</td><td style="text-align:right;font-weight:700;">${date}</td></tr>
            </table>
            <div style="text-align:center;margin:24px 0 0;">
              <a href="${reviewUrl}" style="display:inline-block;background:#b45309;color:#fff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 28px;border-radius:8px;">
                Review Deposit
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
    throw new Error(`Brevo admin alert failed: ${res.status} ${errBody}`);
  }
}

module.exports = { sendAdminDepositAlert };