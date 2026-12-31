import mongoose from 'mongoose';
import { PAID_PLAN_IDS, BILLING_CYCLES, CURRENCY } from '../config/plans.js';

export const PAYMENT_STATUSES = Object.freeze([
  'created',
  'pending',
  'paid',
  'failed',
  'cancelled',
]);

// Non-sensitive order/payment tracking only. Never store card numbers, CVVs, or secrets.
const paymentSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    plan: {
      type: String,
      enum: [...PAID_PLAN_IDS],
      required: true,
    },
    billingCycle: {
      type: String,
      enum: [...BILLING_CYCLES],
      required: true,
    },
    // Amount in smallest currency unit (INR paise). Always computed server-side.
    amount: {
      type: Number,
      required: true,
      min: 100,
    },
    currency: {
      type: String,
      default: CURRENCY,
      required: true,
      uppercase: true,
      maxlength: 10,
    },
    provider: {
      type: String,
      default: 'razorpay',
      required: true,
    },
    razorpayOrderId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      maxlength: 100,
    },
    razorpayPaymentId: {
      type: String,
      default: null,
      trim: true,
      maxlength: 100,
    },
    receipt: {
      type: String,
      required: true,
      trim: true,
      maxlength: 64,
    },
    status: {
      type: String,
      enum: [...PAYMENT_STATUSES],
      default: 'created',
      required: true,
    },
    signatureVerified: {
      type: Boolean,
      default: false,
    },
    subscriptionActivatedAt: {
      type: Date,
      default: null,
    },
    paidAt: {
      type: Date,
      default: null,
    },
    failureCode: {
      type: String,
      default: null,
      trim: true,
      maxlength: 100,
    },
    failureReason: {
      type: String,
      default: null,
      trim: true,
      maxlength: 300,
    },
  },
  {
    timestamps: true,
  }
);

paymentSchema.index({ user: 1, createdAt: -1 });
paymentSchema.index({ status: 1, createdAt: -1 });
paymentSchema.index(
  { razorpayPaymentId: 1 },
  {
    unique: true,
    partialFilterExpression: { razorpayPaymentId: { $type: 'string' } },
  }
);

paymentSchema.set('toJSON', {
  transform: (doc, ret) => {
    delete ret.__v;
    return ret;
  },
});

const Payment = mongoose.models.Payment || mongoose.model('Payment', paymentSchema);

export default Payment;
