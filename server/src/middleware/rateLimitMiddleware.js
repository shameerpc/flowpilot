import { rateLimit } from 'express-rate-limit';

export const FORGOT_PASSWORD_RATE_LIMIT = 10;
export const FORGOT_PASSWORD_RATE_WINDOW_MS = 15 * 60 * 1000;

export const forgotPasswordLimiter = rateLimit({
  windowMs: FORGOT_PASSWORD_RATE_WINDOW_MS,
  limit: FORGOT_PASSWORD_RATE_LIMIT,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many password reset requests, please try again later.',
    code: 'RATE_LIMIT_EXCEEDED',
  },
});

export const AI_SUGGESTIONS_RATE_LIMIT = 10;
export const AI_SUGGESTIONS_RATE_WINDOW_MS = 15 * 60 * 1000;

// Mounted behind authenticate, so req.user._id is always present for per-user limiting.
export const aiSuggestionsLimiter = rateLimit({
  windowMs: AI_SUGGESTIONS_RATE_WINDOW_MS,
  limit: AI_SUGGESTIONS_RATE_LIMIT,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => `ai:${req.user?._id?.toString() || 'anonymous'}`,
  message: {
    success: false,
    message: 'Too many AI suggestion requests. Please wait a few minutes and try again.',
    code: 'RATE_LIMIT_EXCEEDED',
  },
});
