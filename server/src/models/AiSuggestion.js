import mongoose from 'mongoose';

export const AI_SUGGESTION_CATEGORIES = Object.freeze([
  'seo',
  'performance',
  'security',
  'accessibility',
  'content',
]);

export const AI_SUGGESTION_FOCUSES = Object.freeze([
  'all',
  ...AI_SUGGESTION_CATEGORIES,
]);

export const AI_SUGGESTION_PRIORITIES = Object.freeze(['high', 'medium', 'low']);

export const AI_SUGGESTION_BASES = Object.freeze([
  'verified_metadata',
  'ai_recommendation',
  'manual_verification_required',
]);

const suggestionItemSchema = new mongoose.Schema(
  {
    category: {
      type: String,
      enum: [...AI_SUGGESTION_CATEGORIES],
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 140,
    },
    recommendation: {
      type: String,
      required: true,
      trim: true,
      maxlength: 1000,
    },
    priority: {
      type: String,
      enum: [...AI_SUGGESTION_PRIORITIES],
      default: 'medium',
      required: true,
    },
    basis: {
      type: String,
      enum: [...AI_SUGGESTION_BASES],
      default: 'ai_recommendation',
      required: true,
    },
    verificationNote: {
      type: String,
      default: '',
      trim: true,
      maxlength: 500,
    },
  },
  { _id: false }
);

const aiSuggestionSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    website: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Website',
      required: true,
    },
    model: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    focus: {
      type: String,
      enum: [...AI_SUGGESTION_FOCUSES],
      default: 'all',
      required: true,
    },
    verifiedFacts: {
      type: [String],
      default: [],
    },
    summary: {
      type: String,
      default: '',
      trim: true,
      maxlength: 800,
    },
    suggestions: {
      type: [suggestionItemSchema],
      default: [],
    },
    usage: {
      promptTokens: { type: Number, default: null },
      completionTokens: { type: Number, default: null },
      totalTokens: { type: Number, default: null },
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

aiSuggestionSchema.index({ user: 1, website: 1, createdAt: -1 });
aiSuggestionSchema.index({ website: 1, createdAt: -1 });

aiSuggestionSchema.set('toJSON', {
  transform: (doc, ret) => {
    delete ret.__v;
    return ret;
  },
});

const AiSuggestion =
  mongoose.models.AiSuggestion || mongoose.model('AiSuggestion', aiSuggestionSchema);

export default AiSuggestion;
