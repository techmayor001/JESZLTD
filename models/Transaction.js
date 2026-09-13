const mongoose = require("mongoose");

const transactionSchema = mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  type: { type: String, enum: ["deposit", "withdrawal", "loan_payment", "roi", "loan_repayment", "referral_bonus"], required: true },
  amount: { type: Number, required: true },
  status: {
    type: String,
    enum: ["successful", "failed", "pending", "declined"],
    default: "successful"
  },
  description: { type: String },
  reference: { type: String },

  action: { type: String, enum: ["submit", "reversal"], default: "submit" },
  reversalTarget: { type: mongoose.Schema.Types.ObjectId, ref: "AdminPayment", default: null },

  method: { type: String },
  createdAt: { type: Date, default: Date.now },
});

module.exports = mongoose.model("Transaction", transactionSchema);
