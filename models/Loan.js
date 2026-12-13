const mongoose = require("mongoose");

const loanSchema = new mongoose.Schema({

  refNumber: {
    type: String,
    trim: true,
    uppercase: true,
    default: null
  },

  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
  },

  // External borrower
  external: {
    borrowerType: {
      type: String,
      enum: ["company", "individual"]
    },
    borrowerName: {
      type: String,
      trim: true
    },
    email: {
      type: String,
      lowercase: true,
      trim: true
    },
    phone: {
      type: String,
      trim: true
    },
    address: {
      type: String,
      trim: true
    },

    externalGuarantors: [
      {
        fullName: {
          type: String,
          trim: true,
        },
        email: {
          type: String,
          lowercase: true,
          trim: true,
        },
        status: {
          type: String,
          enum: ["pending", "accepted", "declined"],
          default: "pending"
        },
        approvalToken: {
          type: String,   // random token sent in the email link
          select: false   // excluded from normal queries
        },
        tokenExpiresAt: {
          type: Date
        },
        invitedAt: {
          type: Date,
          default: Date.now
        },
        respondedAt: {
          type: Date
        },
        respondedFromIp: {
          type: String   // light audit trail since there's no login
        }
      }
    ]
  },



  initiatedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
  },

  amount: {
    type: Number,
    required: true
  },

  interestAmount: {
    type: Number,
  },

  // What the borrower currently owes (grows with each penalty applied)
  outstandingBalance: {
    type: Number,
    default: 0
  },

  totalRepay: {
    type: Number,
    required: true
  },

  // Running total of how much has been repaid (for reporting / progress bar)
  paidAmount: {
    type: Number,
    default: 0
  },

  interestRate: {
    type: Number,
    required: true
  },

  duration: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "LoanSettings",
  },

  externalDuration: {
    type: Number
  },

  dueDate: {
    type: Date
  },

  // ─── Penalty Tracking ────────────────────────────────────────────────────
  penaltyPercentage: {
    type: Number,
    default: 0
  },

  totalPenalty: {
    type: Number,
    default: 0
  },

  lastPenaltyAppliedAt: {
    type: Date,
    default: null
  },

  penaltyHistory: [
    {
      appliedAt:     { type: Date, default: Date.now },
      periodLabel:   { type: String },
      penaltyRate:   { type: Number },
      penaltyAmount: { type: Number },
      balanceBefore: { type: Number },
      balanceAfter:  { type: Number }
    }
  ],

  // ─── Penalty Waiver Tracking ─────────────────────────────────────────────
  penaltyWaived: {
    type: Boolean,
    default: false
  },

  penaltyWaivedAmount: {
    type: Number,
    default: 0
  },

  penaltyWaivedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    default: null
  },

  penaltyWaivedByName: {
    type: String,
    default: null
  },

  penaltyWaivedAt: {
    type: Date,
    default: null
  },

  penaltyWaiverHistory: [
    {
      waivedAt:      { type: Date, default: Date.now },
      waivedAmount:  { type: Number },
      waivedBy:      { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      waivedByName:  { type: String },
      balanceBefore: { type: Number },
      balanceAfter:  { type: Number },
      reason:        { type: String }
    }
  ],
  
  // ─── Rollover Tracking ───────────────────────────────────────────────────
  rolloverPercentage: {
    type: Number,
    default: 0
  },

  rolloverCount: {
    type: Number,
    default: 0
  },

  rolloverHistory: [
    {
      rolledOverAt:  { type: Date, default: Date.now },
      rolloverFee:   { type: Number },
      balanceBefore: { type: Number },
      balanceAfter:  { type: Number },
      newDueDate:    { type: Date },
      processedBy:   { type: mongoose.Schema.Types.ObjectId, ref: "User" }
    }
  ],

  // When this loan is closed by a rollover, stores the ID of the replacement loan
  rolledIntoLoan: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Loan",
    default: null
  },

  // ─── Guarantors ──────────────────────────────────────────────────────────
  guarantors: [
    {
      guarantor: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
      },
      status: {
        type: String,
        enum: ["pending", "accepted", "declined"],
        default: "pending"
      },
      respondedAt: {
        type: Date
      }
    }
  ],

  // ─── Status ──────────────────────────────────────────────────────────────
  status: {
    type: String,
    enum: [
      "pending",
      "approved",
      "overdue",
      "rejected",
      "paid",
      "rolled_over",
      "reversed"
    ],
    default: "pending"
  },

  // ─── Reversal Tracking ───
  reversedAt:        { type: Date, default: null },
  reversedBy:        { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  reversedByName:    { type: String, default: null },
  reversalReason:    { type: String },
  reversalReference: { type: String },
  reversalMode:      { type: String, enum: ["cancel", "reopen"] },
  reversalSummary:   { type: mongoose.Schema.Types.Mixed },

  overdueAt: {
    type: Date,
    default: null
  },

  paidAt: {
    type: Date,
    default: null
  },

  disbursementMethod: {
    type: String
  },

  disbursementDate: {
    type: Date
  },

  approvedAt: {
    type: Date
  },

  rejectedAt: {
    type: Date
  },

  rejectionReason: {
    type: String
  },

  rejectionDetails: {
    type: String
  },

  createdAt: {
    type: Date,
    default: Date.now
  },

  updatedAt: {
    type: Date,
    default: Date.now
  },
});

module.exports = mongoose.model("Loan", loanSchema);