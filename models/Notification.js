
const mongoose = require('mongoose');

const notificationSchema = new mongoose.Schema(
  {
    // Member receiving the notification
    recipient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },

    // Admin or system that generated it
    sender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },

    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 150
    },

    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: 1000
    },

    type: {
      type: String,
      required: true,
      enum: [
        'deposit',
        'withdrawal',
        'loan',
        'loan_repayment',
        'loan_overdue',
        'loan_rollover',
        'loan_liquidation',
        'guarantor',
        'roi',
        'kyc',
        'account',
        'referral',
        'announcement',
        'poll',
        'system',
        'security'
      ],
      index: true
    },

    // Importance level for styling and prioritization
    priority: {
      type: String,
      enum: ['low', 'normal', 'high', 'urgent'],
      default: 'normal'
    },

    // Read status
    isRead: {
      type: Boolean,
      default: false,
      index: true
    },

    readAt: {
      type: Date,
      default: null
    },

    // Optional link to a related transaction, loan, etc.
    relatedModel: {
      type: String,
      enum: [
        'Transaction',
        'Loan',
        'GuarantorRequest',
        'Poll',
        'User',
        'KYC',
        null
      ],
      default: null
    },

    relatedId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null
    },

    // Internal dashboard route to open on click
    actionUrl: {
      type: String,
      default: null,
      maxlength: 300
    },

    // Optional structured information, e.g. amount or reference
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    },

    // Optional expiration for temporary notifications
    expiresAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true,
    versionKey: false
  }
);

// Efficiently fetch a member's notifications
notificationSchema.index({
  recipient: 1,
  createdAt: -1
});

// Efficiently fetch unread notifications
notificationSchema.index({
  recipient: 1,
  isRead: 1,
  createdAt: -1
});

// Automatically delete expired notifications
notificationSchema.index(
  { expiresAt: 1 },
  {
    expireAfterSeconds: 0,
    partialFilterExpression: {
      expiresAt: { $type: 'date' }
    }
  }
);

module.exports = mongoose.model(
  'Notification',
  notificationSchema
);
