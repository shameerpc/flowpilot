import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { env } from '../config/env.js';

export const authenticate = asyncHandler(async (req, res, next) => {
  const authHeader = req.headers.authorization;
  const bearerMatch = authHeader?.match(/^Bearer\s+(.+)$/i);
  const token = bearerMatch?.[1] || req.cookies?.accessToken;

  if (!token) {
    throw new ApiError(401, 'Authentication required', 'UNAUTHORIZED');
  }

  let payload;
  try {
    payload = jwt.verify(token, env.jwtAccessSecret, { algorithms: ['HS256'] });
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      throw new ApiError(401, 'Access token has expired', 'TOKEN_EXPIRED');
    }
    throw new ApiError(401, 'Invalid access token', 'INVALID_TOKEN');
  }

  if (!payload?.sub) {
    throw new ApiError(401, 'Invalid access token', 'INVALID_TOKEN');
  }

  const user = await User.findById(payload.sub);

  if (!user) {
    throw new ApiError(401, 'User belonging to this token no longer exists', 'UNAUTHORIZED');
  }

  if (!user.isActive) {
    throw new ApiError(403, 'This account has been disabled', 'ACCOUNT_DISABLED');
  }

  req.user = user;
  return next();
});

// Strict role-based authorization middleware. Always mount AFTER authenticate.
export const authorize = (...allowedRoles) => (req, res, next) => {
  if (!req.user) {
    return next(new ApiError(401, 'Authentication required', 'UNAUTHORIZED'));
  }

  if (allowedRoles.length > 0 && !allowedRoles.includes(req.user.role)) {
    return next(
      new ApiError(403, 'You do not have permission to perform this action', 'FORBIDDEN')
    );
  }

  return next();
};
