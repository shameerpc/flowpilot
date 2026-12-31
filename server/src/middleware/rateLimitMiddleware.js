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
