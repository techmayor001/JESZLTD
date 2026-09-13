const mongoose = require("mongoose");

const pollVoteSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    choice: {
      type: String,
      enum: ["support", "against"],
      required: true,
    },
  },
  { timestamps: { createdAt: true, updatedAt: false }, _id: false }
);

const pollSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      required: true,
      trim: true,
    },
    raisedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    status: {
      type: String,
      enum: ["active", "closed"],
      default: "active",
    },
    closesAt: {
      type: Date,
      default: null,
    },
    supportCount: {
      type: Number,
      default: 0,
    },
    againstCount: {
      type: Number,
      default: 0,
    },
    votes: [pollVoteSchema],
  },
  { timestamps: true }
);

module.exports = mongoose.model("Poll", pollSchema);