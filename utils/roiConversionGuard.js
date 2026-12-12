const Settings = require("../models/Settings");

const ROI_CONVERSION_OFF_MSG =
  "ROI conversion is currently disabled by the administrator. Please check back later.";

// Default is ON: only an explicit `false` turns it off.
async function isRoiConversionEnabled() {
  const s = await Settings.getSettings();
  return s.roiConversion?.enabled !== false;
}

// Optional middleware form (use it on routes that already sit behind auth).
async function requireRoiConversionEnabled(req, res, next) {
  try {
    if (await isRoiConversionEnabled()) return next();
    return res.status(403).json({
      success: false,
      roiConversionDisabled: true,
      message: ROI_CONVERSION_OFF_MSG,
    });
  } catch (err) {
    console.error("ROI conversion guard error:", err);
    return res.status(500).json({ success: false, message: "Unable to verify conversion status." });
  }
}

module.exports = { isRoiConversionEnabled, requireRoiConversionEnabled, ROI_CONVERSION_OFF_MSG };