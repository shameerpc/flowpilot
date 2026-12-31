import mongoose from 'mongoose';

export const WEBHOOK_EVENT_STATUSES = Object.freeze([
  'processing',
  'processed',
  'ignored',
  'failed',
]);

const webhookEventSchema = new mongoose.Schema(
  {
    provider: {
      type: String,
      default: 'razorpay',
      required: true,
    },
    eventId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      maxlength: 200,
    },
    eventType: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    orderId: {
      type: String,
      default: null,
      trim: true,
      maxlength: 100,
    },
    paymentId: {
      type: String,
      default: null,
      trim: true,
      maxlength: 100,
    },
    status: {
      type: String,
      enum: [...WEBHOOK_EVENT_STATUSES],
      default: 'processing',
      required: true,
    },
    processedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

webhookEventSchema.index({ eventType: 1, createdAt: -1 });

const WebhookEvent =
  mongoose.models.WebhookEvent || mongoose.model('WebhookEvent', webhookEventSchema);

export default WebhookEvent;
