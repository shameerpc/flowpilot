import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import RefreshToken from '../models/RefreshToken.js';
import { ApiError } from '../utils/ApiError.js';
import { env } from '../config/env.js';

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

const issueRefreshToken = async (user) => {
  const refreshToken = jwt.sign(
    { sub: user._id.toString(), jti: crypto.randomUUID() },
    env.jwtRefreshSecret,
    { expiresIn: env.refreshTokenExpiresIn }
  );

  const { exp } = jwt.decode(refreshToken);

  await RefreshToken.create({
    user: user._id,
    tokenHash: hashToken(refreshToken),
    expiresAt: new Date(exp * 1000),
  });

  return refreshToken;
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

  const accessToken = jwt.sign(
    { sub: user._id.toString(), role: user.role },
    env.jwtAccessSecret,
    { expiresIn: env.accessTokenExpiresIn }
  );
  const refreshToken = await issueRefreshToken(user);

  return {
    user: toSafeUser(user),
    accessToken,
    refreshToken,
  };
};

export const logoutUser = async (refreshToken) => {
  if (!refreshToken) {
    return;
  }

  // Hash lookup works even if the refresh token JWT itself has already expired.
  await RefreshToken.updateOne(
    { tokenHash: hashToken(refreshToken), isRevoked: false },
    { $set: { isRevoked: true, revokedAt: new Date() } }
  );
};

export const getUserProfile = (user) => toSafeUser(user);
