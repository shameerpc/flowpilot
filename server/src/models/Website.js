import mongoose from 'mongoose';
import { WEBSITE_SCHEDULES } from '../config/plans.js';

export const WEBSITE_STATUSES = Object.freeze(['active', 'inactive']);
export const WEBSITE_VERIFICATION_STATUSES = Object.freeze([
  'pending',
  'verified',
  'failed',
]);

const websiteSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    name: {
      type: String,
      required: [true, 'Website name is required'],
      trim: true,
      minlength: [1, 'Website name is required'],
      maxlength: [100, 'Website name must not exceed 100 characters'],
    },
    url: {
      type: String,
      required: [true, 'Website URL is required'],
      trim: true,
      maxlength: [2048, 'Website URL must not exceed 2048 characters'],
    },
    normalizedUrl: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2048,
    },
    status: {
      type: String,
      enum: [...WEBSITE_STATUSES],
      default: 'active',
    },
    verificationStatus: {
      type: String,
      enum: [...WEBSITE_VERIFICATION_STATUSES],
      default: 'pending',
    },
    schedule: {
      type: String,
      enum: [...WEBSITE_SCHEDULES],
      default: 'daily',
      required: true,
    },
    nextAuditAt: {
      type: Date,
      default: () => new Date(),
    },
    // Set to true automatically on plan downgrade when website count exceeds new plan limit.
    isPausedByPlan: {
      type: Boolean,
      default: false,
    },
    lastAuditAt: {
      type: Date,
      default: null,
    },
    latestScore: {
      type: Number,
      default: null,
      min: 0,
      max: 100,
    },
    latestAuditRunId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AuditRun',
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Prevents the same normalized URL from being registered twice by the same user.
// Different users may independently register the same website.
websiteSchema.index({ user: 1, normalizedUrl: 1 }, { unique: true });
websiteSchema.index({ user: 1, createdAt: -1 });
websiteSchema.index({ user: 1, status: 1 });
websiteSchema.index({ status: 1, isPausedByPlan: 1, nextAuditAt: 1 });

websiteSchema.set('toJSON', {
  transform: (doc, ret) => {
    delete ret.__v;
    return ret;
  },
});

const Website = mongoose.models.Website || mongoose.model('Website', websiteSchema);

export default Website;
