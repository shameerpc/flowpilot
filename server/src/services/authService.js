import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import User from '../models/User.js';
import RefreshToken from '../models/RefreshToken.js';
import { sendPasswordResetEmail } from './emailService.js';
import { recordAuditLog } from './auditLogService.js';
import { ApiError } from '../utils/ApiError.js';
import { env } from '../config/env.js';

const PASSWORD_RESET_TOKEN_TTL_MS = 15 * 60 * 1000;
const PASSWORD_RESET_TOKEN_PATTERN = /^[0-9a-f]{64}$/;

const hashToken = (token) =>
  crypto.createHash('sha256').update(token).digest('hex');

const toSafeUser = (user) => ({
  id: user._id.toString(),
  name: user.name,
  email: user.email,
  role: user.role,
  isActive: user.isActive,
  subscriptionPlan: user.subscriptionPlan,
  createdAt: user.createdAt,
  updatedAt: user.updatedAt,
});

const signAccessToken = (user) =>
  jwt.sign(
    { sub: user._id.toString(), role: user.role },
    env.jwtAccessSecret,
    { expiresIn: env.accessTokenExpiresIn }
  );

// Signs a refresh JWT in memory without persisting it, so rotation can persist it
// only after atomically revoking the previous token.
const createRefreshToken = (user) => {
  const token = jwt.sign(
    { sub: user._id.toString(), jti: crypto.randomUUID(), tokenType: 'refresh' },
    env.jwtRefreshSecret,
    { algorithm: 'HS256', expiresIn: env.refreshTokenExpiresIn }
  );

  const { exp } = jwt.decode(token);

  return {
    token,
    tokenHash: hashToken(token),
    expiresAt: new Date(exp * 1000),
  };
};

const issueRefreshToken = async (user) => {
  const { token, tokenHash, expiresAt } = createRefreshToken(user);

  await RefreshToken.create({
    user: user._id,
    tokenHash,
    expiresAt,
  });

  return token;
};

const revokeTokenDocument = (id) =>
  RefreshToken.updateOne(
    { _id: id, isRevoked: false },
    { $set: { isRevoked: true, revokedAt: new Date() } }
  );

// The RefreshToken schema has no familyId column; it links tokens to their user
// (indexed by { user: 1, isRevoked: 1 }), so family revocation revokes that user's
// remaining active refresh tokens.
const revokeTokenFamily = (userId) =>
  RefreshToken.updateMany(
    { user: userId, isRevoked: false },
    { $set: { isRevoked: true, revokedAt: new Date() } }
  );

// Distinguishes a genuine later replay from a concurrent request that overlapped a
// rotation of the same token. Sequential replays only start after the winner's HTTP
// response, which is strictly after the successor document was persisted.
const isConcurrentRotationOverlap = async (storedToken, requestStartedAtMs) => {
  if (!storedToken.replacedByTokenHash) {
    // Revoked without a rotation successor (e.g. logout): not a concurrent rotation.
    return false;
  }

  const successor = await RefreshToken.findOne({
    tokenHash: storedToken.replacedByTokenHash,
  })
    .select('createdAt')
    .lean();

  // Successor not persisted yet: the winning rotation is still in flight.
  if (!successor) {
    return true;
  }

  return requestStartedAtMs <= successor.createdAt.getTime();
};

export const registerUser = async ({ name, email, password }) => {
  const existingUser = await User.exists({ email });

  if (existingUser) {
    throw new ApiError(409, 'Email is already registered', 'EMAIL_EXISTS');
  }

  const user = await User.create({ name, email, password });
  return toSafeUser(user);
};

export const loginUser = async ({ email, password }) => {
  const user = await User.findOne({ email }).select('+password');

  if (!user || !(await user.comparePassword(password))) {
    throw new ApiError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
  }

  if (!user.isActive) {
    throw new ApiError(403, 'This account has been disabled', 'ACCOUNT_DISABLED');
  }

  const accessToken = signAccessToken(user);
  const refreshToken = await issueRefreshToken(user);

  return {
    user: toSafeUser(user),
    accessToken,
    refreshToken,
  };
};

export const refreshUser = async (refreshToken) => {
  const requestStartedAtMs = Date.now();

  if (typeof refreshToken !== 'string' || !refreshToken) {
    throw new ApiError(401, 'Refresh token is required', 'UNAUTHORIZED');
  }

  let payload;
  try {
    payload = jwt.verify(refreshToken, env.jwtRefreshSecret, { algorithms: ['HS256'] });
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      await RefreshToken.updateOne(
        { tokenHash: hashToken(refreshToken), isRevoked: false },
        { $set: { isRevoked: true, revokedAt: new Date() } }
      );
      throw new ApiError(401, 'Refresh token has expired', 'TOKEN_EXPIRED');
    }
    throw new ApiError(401, 'Invalid refresh token', 'INVALID_TOKEN');
  }

  if (
    payload.tokenType !== 'refresh' ||
    typeof payload.sub !== 'string' ||
    !mongoose.isValidObjectId(payload.sub)
  ) {
    throw new ApiError(401, 'Invalid refresh token', 'INVALID_TOKEN');
  }

  const tokenHash = hashToken(refreshToken);
  const storedToken = await RefreshToken.findOne({ tokenHash });

  if (!storedToken || storedToken.user.toString() !== payload.sub) {
    throw new ApiError(401, 'Invalid refresh token', 'INVALID_TOKEN');
  }

  // Presenting an already rotated or revoked token is treated as replay and revokes the
  // token family, unless this request overlapped a concurrent in-flight rotation of it.
  if (storedToken.isRevoked) {
    if (!(await isConcurrentRotationOverlap(storedToken, requestStartedAtMs))) {
      await revokeTokenFamily(storedToken.user);
      await recordAuditLog({
        actor: storedToken.user,
        action: 'auth.token.refresh_replay',
        resourceType: 'user',
        resourceId: storedToken.user.toString(),
        status: 'failure',
        metadata: { reason: 'revoked_refresh_token_reused' },
      });
    }
    throw new ApiError(401, 'Invalid refresh token', 'INVALID_TOKEN');
  }

  // TTL index deletion lags behind expiry; enforce expiresAt explicitly as well.
  if (storedToken.expiresAt.getTime() <= Date.now()) {
    await revokeTokenDocument(storedToken._id);
    throw new ApiError(401, 'Refresh token has expired', 'TOKEN_EXPIRED');
  }

  const user = await User.findById(storedToken.user);

  if (!user) {
    await revokeTokenDocument(storedToken._id);
    throw new ApiError(401, 'User belonging to this token no longer exists', 'UNAUTHORIZED');
  }

  if (!user.isActive) {
    await revokeTokenDocument(storedToken._id);
    throw new ApiError(403, 'This account has been disabled', 'ACCOUNT_DISABLED');
  }

  const accessToken = signAccessToken(user);
  const rotated = createRefreshToken(user);
  const now = new Date();

  // Atomic compare-and-swap on a single document: only one concurrent request can
  // transition isRevoked from false to true. Works on standalone MongoDB (no replica set).
  const claimResult = await RefreshToken.updateOne(
    { tokenHash, isRevoked: false, expiresAt: { $gt: now } },
    {
      $set: {
        isRevoked: true,
        revokedAt: now,
        replacedByTokenHash: rotated.tokenHash,
      },
    }
  );

  if (claimResult.modifiedCount !== 1) {
    // We observed isRevoked === false above and then lost the atomic CAS, so another
    // request rotated (or revoked) it concurrently while this request was in flight.
    // A concurrent race loser must never revoke the winner's newly issued token.
    throw new ApiError(401, 'Invalid refresh token', 'INVALID_TOKEN');
  }

  // Only persist the successor hash after winning rotation of the previous token.
  await RefreshToken.create({
    user: user._id,
    tokenHash: rotated.tokenHash,
    expiresAt: rotated.expiresAt,
  });

  return {
    user: toSafeUser(user),
    accessToken,
    refreshToken: rotated.token,
  };
};

export const logoutUser = async (refreshToken) => {
  if (!refreshToken) {
    return null;
  }

  // Hash lookup works even if the refresh token JWT itself has already expired.
  const revoked = await RefreshToken.findOneAndUpdate(
    { tokenHash: hashToken(refreshToken), isRevoked: false },
    { $set: { isRevoked: true, revokedAt: new Date() } },
    { returnDocument: 'after' }
  ).select('user');

  return revoked ? revoked.user.toString() : null;
};

export const getUserProfile = (user) => toSafeUser(user);

export const requestPasswordReset = async (email) => {
  // Generate the token regardless of account existence to keep timing similar.
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);

  const user = await User.findOne({ email }).select('_id email role');

  if (!user) {
    return null;
  }

  // Requesting a new reset link replaces any previous outstanding link for this user.
  await User.updateOne(
    { _id: user._id },
    {
      $set: {
        passwordResetTokenHash: tokenHash,
        passwordResetExpiresAt: new Date(Date.now() + PASSWORD_RESET_TOKEN_TTL_MS),
      },
    }
  );

  await sendPasswordResetEmail({ to: user.email, token });

  return { id: user._id.toString(), email: user.email, role: user.role };
};

export const resetPassword = async (token, newPassword) => {
  if (typeof token !== 'string' || !PASSWORD_RESET_TOKEN_PATTERN.test(token)) {
    throw new ApiError(400, 'Invalid or expired password reset token', 'INVALID_RESET_TOKEN');
  }

  const tokenHash = hashToken(token);

  // Atomically consume the hashed token: only one request (concurrent or sequential)
  // can match a non-expired hash, which also clears it to enforce single-use.
  const user = await User.findOneAndUpdate(
    {
      passwordResetTokenHash: tokenHash,
      passwordResetExpiresAt: { $gt: new Date() },
    },
    {
      $set: {
        passwordResetTokenHash: null,
        passwordResetExpiresAt: null,
      },
    },
    { returnDocument: 'after' }
  );

  if (!user) {
    throw new ApiError(400, 'Invalid or expired password reset token', 'INVALID_RESET_TOKEN');
  }

  // Assigning password and calling save() uses the User pre('save') bcrypt hook.
  user.password = newPassword;
  await user.save();

  // Invalidate all existing refresh sessions after a credential reset.
  await revokeTokenFamily(user._id);

  return toSafeUser(user);
};
