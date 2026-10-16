// utils/rolloverWindow.js
// Single source of truth for "can this loan be rolled over right now?"
// Driven entirely by Settings.rolloverWindow (admin-configurable).

const DAY = 24 * 60 * 60 * 1000;

function computeRolloverWindow(loan, settings, now = new Date()) {
  const cfg     = (settings && settings.rolloverWindow) || {};
  const enabled = cfg.enabled !== false;
  const before  = Number.isFinite(cfg.opensDaysBeforeDue) ? cfg.opensDaysBeforeDue : 3;
  const after   = Number.isFinite(cfg.closesDaysAfterDue) ? cfg.closesDaysAfterDue : 0;

  const base = { enabled, opensDaysBeforeDue: before, closesDaysAfterDue: after };

  if (!loan || !loan.dueDate) {
    return { ...base, open: false, reason: "no_due_date", opensAt: null, closesAt: null };
  }

  const due      = new Date(loan.dueDate);
  const opensAt  = new Date(due.getTime() - before * DAY);
  const closesAt = new Date(due.getTime() + after * DAY);

  let reason = null;
  if (!enabled)            reason = "disabled";
  else if (now < opensAt)  reason = "not_yet";
  else if (now > closesAt) reason = "closed";

  return { ...base, open: !reason, reason, opensAt, closesAt };
}

function rolloverClosedMessage(w) {
  const fmt = (d) =>
    new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric" });

  switch (w.reason) {
    case "disabled": return "Rollover is currently not available.";
    case "not_yet":  return `Rollover opens on ${fmt(w.opensAt)}.`;
    case "closed":   return `The rollover window for this loan closed on ${fmt(w.closesAt)}.`;
    default:         return "Rollover is not available for this loan.";
  }
}

module.exports = { computeRolloverWindow, rolloverClosedMessage };