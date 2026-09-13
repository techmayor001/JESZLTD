const mongoose = require("mongoose");

/* ============================================================
   APPROVER SUB-SCHEMA
============================================================ */
const approverSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    status: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
    },

    respondedAt: {
      type: Date,
    },
  },
  { _id: false }
);

/* ============================================================
   APPROVAL SCHEMA
============================================================ */
const approvalSchema = new mongoose.Schema(
  {
    resourceType: {
      type: String,
      required: true,
    },

    resourceId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      refPath: "resourceType",
    },

    initiatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    approvers: {
      type: [approverSchema],
      validate: {
        validator: (arr) => arr.length >= 2,
        message: "An approval requires at least two approvers.",
      },
      required: true,
    },

    status: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model("Approval", approvalSchema);