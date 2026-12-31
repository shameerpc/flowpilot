import mongoose from 'mongoose';

export const AUDIT_RESOURCE_TYPES = Object.freeze([
  'user',
  'website',
  'subscription',
  'payment',
  'audit_log',
  'ai_suggestion',
  'system',
]);

export const AUDIT_STATUSES = Object.freeze(['success', 'failure']);
export const AUDIT_ACTOR_ROLES = Object.freeze(['user', 'admin', 'system']);

const auditLogSchema = new mongoose.Schema(
  {
    actor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    actorEmail: {
      type: String,
      default: null,
      trim: true,
      lowercase: true,
      maxlength: 255,
    },
    actorRole: {
      type: String,
      enum: [...AUDIT_ACTOR_ROLES, null],
      default: null,
    },
    action: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    resourceType: {
      type: String,
      enum: [...AUDIT_RESOURCE_TYPES],
      required: true,
    },
    resourceId: {
      type: String,
      default: null,
      trim: true,
      maxlength: 100,
    },
    status: {
      type: String,
      enum: [...AUDIT_STATUSES],
      default: 'success',
      required: true,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    ipAddress: {
      type: String,
      default: null,
      trim: true,
      maxlength: 100,
    },
    userAgent: {
      type: String,
      default: null,
      trim: true,
      maxlength: 512,
    },
  },
  {
    // Append-only logs: record creation time only.
    timestamps: { createdAt: true, updatedAt: false },
  }
);

auditLogSchema.index({ actor: 1, createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });
auditLogSchema.index({ resourceType: 1, resourceId: 1, createdAt: -1 });
auditLogSchema.index({ createdAt: -1 });

auditLogSchema.set('toJSON', {
  transform: (doc, ret) => {
    delete ret.__v;
    return ret;
  },
});

const AuditLog = mongoose.models.AuditLog || mongoose.model('AuditLog', auditLogSchema);

export default AuditLog;
