// utils/loanTime.js

const MINUTE = 60 * 1000;
const HOUR   = 60 * MINUTE;
const DAY    = 24 * HOUR;

const MULTIPLIERS = {
  minutes: MINUTE,
  hours:   HOUR,
  daily:   DAY,
  days:    DAY,
  weeks:   7 * DAY,
  months:  30 * DAY, // financial month
};

function computeDueDate(baseDate, value, unit = "months") {
  const base = new Date(baseDate || Date.now()).getTime();
  const n = Number(value);

  if (Number.isNaN(base) || !Number.isFinite(n) || n <= 0) return null;

  const mult = MULTIPLIERS[String(unit).toLowerCase()] || MULTIPLIERS.months;
  return new Date(base + mult * n);
}

module.exports = { computeDueDate };