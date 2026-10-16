const fmt = (n) =>
  Number(n || 0).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const fmtDate = (d) =>
  d ? new Date(d).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" }) : "—";

const esc = (s = "") =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const row = (label, value) =>
  `<tr><td style="padding:6px 0;">${label}</td><td style="text-align:right;font-weight:700;">${esc(value)}</td></tr>`;

const THEMES = {
  green: { from: "#15803d", to: "#22c55e", sub: "#dcfce7", accent: "#15803d", tint: "#f0fdf4", border: "#bbf7d0" },
  amber: { from: "#b45309", to: "#f59e0b", sub: "#fef3c7", accent: "#b45309", tint: "#fffbeb", border: "#fde68a" },
  blue:  { from: "#1e3a8a", to: "#3b82f6", sub: "#dbeafe", accent: "#1d4ed8", tint: "#eff6ff", border: "#bfdbfe" },
};

function shell({ theme = "green", subtitle = "Multipurpose Cooperative Society Ltd", title, intro, highlight, rows = [], notice, button }) {
  const t = THEMES[theme];
  return `
    <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;background:#f8fafc;">
      <div style="background:linear-gradient(135deg,${t.from},${t.to});border-radius:16px;padding:28px;text-align:center;">
        <h1 style="color:#fff;font-size:20px;margin:0;">CLUB DE STARS</h1>
        <p style="color:${t.sub};font-size:12px;margin:4px 0 0;">${subtitle}</p>
      </div>
      <div style="background:#fff;border-radius:16px;padding:28px;margin-top:16px;box-shadow:0 1px 3px rgba(0,0,0,0.1);">
        <h2 style="color:#111827;font-size:18px;margin:0 0 12px;">${title}</h2>
        <p style="color:#4b5563;font-size:14px;line-height:1.6;">${intro}</p>
        ${highlight ? `
        <div style="background:${t.tint};border:1px solid ${t.border};border-radius:10px;padding:18px;margin:20px 0;text-align:center;">
          <p style="color:#6b7280;font-size:12px;margin:0 0 4px;text-transform:uppercase;letter-spacing:.05em;">${highlight.label}</p>
          <p style="color:${t.accent};font-size:28px;font-weight:800;margin:0;">${highlight.value}</p>
        </div>` : ""}
        <table style="width:100%;font-size:13px;color:#374151;border-collapse:collapse;">${rows.join("")}</table>
        ${notice ? `
        <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:10px;padding:14px;margin-top:18px;font-size:12px;line-height:1.6;color:#991b1b;">${notice}</div>` : ""}
        ${button ? `
        <div style="text-align:center;margin:24px 0 0;">
          <a href="${button.url}" style="display:inline-block;background:${t.accent};color:#fff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 28px;border-radius:8px;">${button.label}</a>
        </div>` : ""}
      </div>
      <p style="text-align:center;color:#9ca3af;font-size:11px;margin-top:16px;">
        Club De Stars Multipurpose Cooperative Society Ltd · Powered by JESZ LTD
      </p>
    </div>`;
}

async function sendBrevo({ to, subject, html }) {
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", "api-key": process.env.BREVO_API_KEY },
    body: JSON.stringify({
      sender: {
        name: process.env.BREVO_SENDER_NAME || "Club De Stars Cooperative",
        email: process.env.BREVO_SENDER_EMAIL,
      },
      to: [{ email: to }],
      subject,
      htmlContent: html,
    }),
  });
  if (!res.ok) throw new Error(`Brevo send failed: ${res.status} ${await res.text()}`);
}

module.exports = { fmt, fmtDate, esc, row, shell, sendBrevo };