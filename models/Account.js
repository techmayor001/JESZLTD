const mongoose = require("mongoose");

const monthlyRoiSchema = new mongoose.Schema({
  month: { type: String, required: true }, // "YYYY-MM"
  roi: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now }
});

// One entry per ROI → savings conversion (and its reversal state)
const roiConversionSchema = new mongoose.Schema({
  amount:    { type: Number, required: true, min: 0 },
  reference: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },

  // Snapshot at conversion time (only present on conversions made after this update)
  balanceBefore: { type: Number },
  roiBefore:     { type: Number },

  // Reversal tracking
  reversed:          { type: Boolean, default: false },
  reversedAt:        { type: Date },
  reversedBy:        { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  reversalReference: { type: String }
});

const accountSchema = mongoose.Schema({
  ownerType: {
    type: String,
    enum: ["User", "KiddiesAccount"],
    required: true
  },
  ownerId: {
    type: mongoose.Schema.Types.ObjectId,
    required: true,
    refPath: "ownerType"
  },
  accountType: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "MemberType"
  },
  balance: { type: Number, default: 0 },

  monthlyRoiHistory: [monthlyRoiSchema],

  accumulativeROI: { type: Number, default: 0 },

  roiConversionHistory: [roiConversionSchema],

  lastRoiPayout: { type: Date, default: null },
  createdAt:     { type: Date, default: Date.now },
  updatedAt:     { type: Date, default: Date.now }
});

// Speeds up the date-range audit query
accountSchema.index({ "roiConversionHistory.createdAt": 1 });

module.exports = mongoose.model("Account", accountSchema);