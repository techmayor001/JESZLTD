const fmt = (n) =>
  Number(n || 0).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const escapeHtml = (s = "") =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

async function sendWithdrawalSuccessEmail({
  email,
  firstName,
  amount,          // gross requested
  netAmount,       // actual payout
  penaltyAmount = 0,
  penaltyRate = 0,
  balanceAfter,    // savings balance remaining
  roiAfter = null, // ROI remaining (optional)
  bankName,
  accountName,
  accountNumber,
  reference,
  deactivated = false,
  dashboardUrl,
}) {
  const date = new Date().toLocaleString("en-NG", {
    day: "numeric", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });

  const maskedAcct = accountNumber ? `••••${String(accountNumber).slice(-4)}` : "N/A";
  const totalLeft  = Number(balanceAfter || 0) + Number(roiAfter || 0);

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
      to: [{ email }],
      subject: `✅ Withdrawal Approved — ₦${fmt(netAmount)} on its way`,
      htmlContent: `
        <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;background:#f8fafc;">
          <div style="background:linear-gradient(135deg,#15803d,#22c55e);border-radius:16px;padding:28px;text-align:center;">
            <h1 style="color:#fff;font-size:20px;margin:0;">CLUB DE STARS</h1>
            <p style="color:#dcfce7;font-size:12px;margin:4px 0 0;">Multipurpose Cooperative Society Ltd</p>
          </div>
          <div style="background:#fff;border-radius:16px;padding:28px;margin-top:16px;box-shadow:0 1px 3px rgba(0,0,0,0.1);">
            <h2 style="color:#111827;font-size:18px;margin:0 0 12px;">✅ Withdrawal Approved</h2>
            <p style="color:#4b5563;font-size:14px;line-height:1.6;">
              Hi ${escapeHtml(firstName || "there")}, your withdrawal request has been approved and paid out to your bank account.
            </p>
            <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:18px;margin:20px 0;text-align:center;">
              <p style="color:#6b7280;font-size:12px;margin:0 0 4px;text-transform:uppercase;letter-spacing:.05em;">Amount Paid Out</p>
              <p style="color:#15803d;font-size:28px;font-weight:800;margin:0;">₦${fmt(netAmount)}</p>
            </div>
            <table style="width:100%;font-size:13px;color:#374151;border-collapse:collapse;">
              <tr><td style="padding:6px 0;">Amount Requested</td><td style="text-align:right;font-weight:700;">₦${fmt(amount)}</td></tr>
              ${penaltyAmount > 0 ? `<tr><td style="padding:6px 0;">Withdrawal Fee (${penaltyRate}%)</td><td style="text-align:right;font-weight:700;">₦${fmt(penaltyAmount)}</td></tr>` : ""}
              <tr><td style="padding:6px 0;">Savings Balance Left</td><td style="text-align:right;font-weight:700;color:#15803d;">₦${fmt(balanceAfter)}</td></tr>
              ${roiAfter !== null ? `<tr><td style="padding:6px 0;">ROI Left</td><td style="text-align:right;font-weight:700;">₦${fmt(roiAfter)}</td></tr>
              <tr><td style="padding:6px 0;">Total Remaining</td><td style="text-align:right;font-weight:700;color:#15803d;">₦${fmt(totalLeft)}</td></tr>` : ""}
              <tr><td style="padding:6px 0;">Bank</td><td style="text-align:right;font-weight:700;">${escapeHtml(bankName || "N/A")}</td></tr>
              <tr><td style="padding:6px 0;">Account</td><td style="text-align:right;font-weight:700;">${escapeHtml(accountName || "")} ${maskedAcct}</td></tr>
              <tr><td style="padding:6px 0;">Reference</td><td style="text-align:right;font-weight:700;font-size:12px;">${escapeHtml(reference)}</td></tr>
              <tr><td style="padding:6px 0;">Date</td><td style="text-align:right;font-weight:700;">${date}</td></tr>
            </table>
            ${deactivated ? `
            <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:12px;margin-top:16px;font-size:12px;color:#92400e;">
              Your remaining balance is below the ₦10,000 minimum, so your account has been deactivated. Please contact the cooperative office for assistance.
            </div>` : ""}
            <div style="text-align:center;margin:24px 0 0;">
              <a href="${dashboardUrl}" style="display:inline-block;background:#15803d;color:#fff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 28px;border-radius:8px;">
                View Dashboard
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
    throw new Error(`Brevo send failed: ${res.status} ${errBody}`);
  }
}

module.exports = { sendWithdrawalSuccessEmail };