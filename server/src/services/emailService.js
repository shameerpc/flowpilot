import { env } from '../config/env.js';

const MAX_DEV_OUTBOX_SIZE = 50;

// Local-development only store of sent reset links, so developers and tests can
// inspect reset URLs without an external email provider. Never used in production.
export const developmentEmailOutbox = [];

export const buildPasswordResetUrl = (token) =>
  `${env.clientUrl}/reset-password/${token}`;

export const sendPasswordResetEmail = async ({ to, token }, options = {}) => {
  const isProduction = options.isProduction ?? env.isProduction;

  if (isProduction) {
    // No external email provider is integrated yet. Never log or expose tokens in production.
    return;
  }

  const resetUrl = buildPasswordResetUrl(token);

  developmentEmailOutbox.push({ to, resetUrl, createdAt: new Date() });
  if (developmentEmailOutbox.length > MAX_DEV_OUTBOX_SIZE) {
    developmentEmailOutbox.shift();
  }

  console.info(`[DEV ONLY] Password reset link for ${to}: ${resetUrl}`);
};
