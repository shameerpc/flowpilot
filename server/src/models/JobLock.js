import mongoose from 'mongoose';

export const JOB_STATUSES = Object.freeze(['idle', 'running', 'success', 'failure']);

const jobLockSchema = new mongoose.Schema(
  {
    jobName: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      maxlength: 100,
    },
    lockToken: {
      type: String,
      default: null,
    },
    lockedBy: {
      type: String,
      default: null,
      trim: true,
      maxlength: 200,
    },
    lockedAt: {
      type: Date,
      default: null,
    },
    // Lease expiration timestamp. Locks past lockUntil can be safely recovered.
    lockUntil: {
      type: Date,
      default: null,
    },
    lastStartedAt: {
      type: Date,
      default: null,
    },
    lastCompletedAt: {
      type: Date,
      default: null,
    },
    lastStatus: {
      type: String,
      enum: [...JOB_STATUSES],
      default: 'idle',
      required: true,
    },
    lastDurationMs: {
      type: Number,
      default: null,
      min: 0,
    },
    lastResult: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    lastError: {
      type: String,
      default: null,
      maxlength: 500,
    },
    runCount: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  {
    timestamps: true,
  }
);

jobLockSchema.index({ lockUntil: 1 });

jobLockSchema.set('toJSON', {
  transform: (doc, ret) => {
    delete ret.__v;
    delete ret.lockToken;
    return ret;
  },
});

const JobLock = mongoose.models.JobLock || mongoose.model('JobLock', jobLockSchema);

export default JobLock;
