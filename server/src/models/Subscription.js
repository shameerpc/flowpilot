import mongoose from 'mongoose';
import {
  PLAN_IDS,
  DEFAULT_PLAN_ID,
  SUBSCRIPTION_STATUSES,
  BILLING_CYCLES,
} from '../config/plans.js';

const subscriptionSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    plan: {
      type: String,
      enum: [...PLAN_IDS],
      default: DEFAULT_PLAN_ID,
      lowercase: true,
      trim: true,
      required: true,
    },
    status: {
      type: String,
      enum: [...SUBSCRIPTION_STATUSES],
      default: 'active',
      required: true,
    },
    startDate: {
      type: Date,
      default: Date.now,
      required: true,
    },
    endDate: {
      type: Date,
      default: null,
    },
    billingCycle: {
      type: String,
      enum: [...BILLING_CYCLES],
      default: 'monthly',
      required: true,
    },
    // Non-sensitive provider metadata only. Never store card numbers, CVVs, or secrets.
    paymentProvider: {
      type: String,
      default: null,
      trim: true,
      maxlength: 50,
    },
    paymentReference: {
      type: String,
      default: null,
      trim: true,
      maxlength: 255,
    },
    // Monthly audit usage tracked server-side with lazy calendar-month (UTC) resets.
    auditsUsedThisMonth: {
      type: Number,
      default: 0,
      min: 0,
    },
    usagePeriodStart: {
      type: Date,
      default: Date.now,
    },
    // Internal short-lived lease fields used to serialize concurrent website
    // creation per user (works on standalone MongoDB without transactions).
    websiteLockToken: {
      type: String,
      default: null,
      select: false,
    },
    websiteLockUntil: {
      type: Date,
      default: null,
      select: false,
    },
  },
  {
    timestamps: true,
  }
);

subscriptionSchema.index({ status: 1, endDate: 1 });

const Subscription =
  mongoose.models.Subscription || mongoose.model('Subscription', subscriptionSchema);

export default Subscription;
