import mongoose from 'mongoose';

export const AUDIT_RUN_STATUSES = Object.freeze([
  'queued',
  'running',
  'completed',
  'failed',
]);

export const AUDIT_RUN_TRIGGERS = Object.freeze(['scheduled', 'manual']);

export const AUDIT_AI_STATUSES = Object.freeze([
  'skipped_plan',
  'pending',
  'completed',
  'failed',
]);

export const AUDIT_ISSUE_SEVERITIES = Object.freeze(['critical', 'warning', 'info']);

export const AUDIT_ISSUE_CATEGORIES = Object.freeze([
  'seo',
  'performance',
  'security',
  'accessibility',
  'content',
]);

const auditIssueSchema = new mongoose.Schema(
  {
    category: {
      type: String,
      enum: [...AUDIT_ISSUE_CATEGORIES],
      required: true,
    },
    severity: {
      type: String,
      enum: [...AUDIT_ISSUE_SEVERITIES],
      required: true,
    },
    code: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: 500,
    },
    recommendation: {
      type: String,
      required: true,
      trim: true,
      maxlength: 500,
    },
  },
  { _id: false }
);

const auditRunSchema = new mongoose.Schema(
  {
    website: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Website',
      required: true,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    status: {
      type: String,
      enum: [...AUDIT_RUN_STATUSES],
      default: 'queued',
      required: true,
    },
    trigger: {
      type: String,
      enum: [...AUDIT_RUN_TRIGGERS],
      default: 'scheduled',
      required: true,
    },
    // Higher number runs first (Business=3, Pro=2, Free=1).
    priority: {
      type: Number,
      default: 1,
      required: true,
    },
    // Deterministic key (e.g. websiteId:scheduleWindow) prevents duplicate runs.
    idempotencyKey: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      maxlength: 200,
    },
    attempt: {
      type: Number,
      default: 0,
      min: 0,
    },
    maxAttempts: {
      type: Number,
      default: 3,
      min: 1,
      max: 10,
    },
    nextRetryAt: {
      type: Date,
      default: null,
    },
    errorReason: {
      type: String,
      default: null,
      maxlength: 500,
    },
    durationMs: {
      type: Number,
      default: null,
      min: 0,
    },
    pagesScanned: {
      type: Number,
      default: 0,
      min: 0,
    },
    overallScore: {
      type: Number,
      default: null,
      min: 0,
      max: 100,
    },
    categoryScores: {
      seo: { type: Number, default: null, min: 0, max: 100 },
      performance: { type: Number, default: null, min: 0, max: 100 },
      security: { type: Number, default: null, min: 0, max: 100 },
      accessibility: { type: Number, default: null, min: 0, max: 100 },
      content: { type: Number, default: null, min: 0, max: 100 },
    },
    issues: {
      type: [auditIssueSchema],
      default: [],
    },
    // Structured raw check metrics (no raw HTML persisted).
    checks: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    aiSuggestions: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    aiStatus: {
      type: String,
      enum: [...AUDIT_AI_STATUSES],
      default: 'pending',
      required: true,
    },
    aiError: {
      type: String,
      default: null,
      maxlength: 300,
    },
    startedAt: {
      type: Date,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

auditRunSchema.index({ website: 1, createdAt: -1 });
auditRunSchema.index({ user: 1, createdAt: -1 });
auditRunSchema.index({ status: 1, priority: -1, nextRetryAt: 1, createdAt: 1 });

auditRunSchema.set('toJSON', {
  transform: (doc, ret) => {
    delete ret.__v;
    return ret;
  },
});

const AuditRun = mongoose.models.AuditRun || mongoose.model('AuditRun', auditRunSchema);

export default AuditRun;
