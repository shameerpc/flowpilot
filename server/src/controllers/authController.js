import {
  registerUser,
  loginUser,
  logoutUser,
  getUserProfile,
} from '../services/authService.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { env } from '../config/env.js';

const baseCookieOptions = {
  httpOnly: true,
  secure: env.isProduction,
  sameSite: env.isProduction ? 'none' : 'lax',
};

const accessCookieOptions = {
  ...baseCookieOptions,
  path: '/',
  maxAge: env.accessTokenTtlMs,
};

// Restrict the refresh cookie to auth routes; this also covers future /refresh rotation.
const refreshCookieOptions = {
  ...baseCookieOptions,
  path: '/api/auth',
  maxAge: env.refreshTokenTtlMs,
};

export const register = asyncHandler(async (req, res) => {
  const user = await registerUser(req.body);

  res.status(201).json({
    success: true,
    message: 'Registration successful',
    data: { user },
  });
});

export const login = asyncHandler(async (req, res) => {
  const { user, accessToken, refreshToken } = await loginUser(req.body);

  res.cookie('accessToken', accessToken, accessCookieOptions);
  res.cookie('refreshToken', refreshToken, refreshCookieOptions);

  res.status(200).json({
    success: true,
    message: 'Login successful',
    data: { user },
  });
});

export const logout = asyncHandler(async (req, res) => {
  await logoutUser(req.cookies?.refreshToken);

  // Cookie attributes must match the original cookies for browsers to clear them.
  res.clearCookie('accessToken', { ...baseCookieOptions, path: '/' });
  res.clearCookie('refreshToken', { ...baseCookieOptions, path: '/api/auth' });

  res.status(200).json({
    success: true,
    message: 'Logout successful',
    data: null,
  });
});

export const getMe = asyncHandler(async (req, res) => {
  res.status(200).json({
    success: true,
    message: 'User profile retrieved successfully',
    data: { user: getUserProfile(req.user) },
  });
});
