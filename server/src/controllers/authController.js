import {
  registerUser,
  loginUser,
  refreshUser,
  logoutUser,
  getUserProfile,
  requestPasswordReset,
  resetPassword as resetPasswordForUser,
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

// Restrict the refresh cookie to auth routes; this also covers /refresh rotation.
const refreshCookieOptions = {
  ...baseCookieOptions,
  path: '/api/auth',
  maxAge: env.refreshTokenTtlMs,
};

const setAuthCookies = (res, accessToken, refreshToken) => {
  res.cookie('accessToken', accessToken, accessCookieOptions);
  res.cookie('refreshToken', refreshToken, refreshCookieOptions);
};

const clearAuthCookies = (res) => {
  // Cookie attributes must match the original cookies for browsers to clear them.
  res.clearCookie('accessToken', { ...baseCookieOptions, path: '/' });
  res.clearCookie('refreshToken', { ...baseCookieOptions, path: '/api/auth' });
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

  setAuthCookies(res, accessToken, refreshToken);

  res.status(200).json({
    success: true,
    message: 'Login successful',
    data: { user },
  });
});

export const refresh = asyncHandler(async (req, res) => {
  try {
    const { user, accessToken, refreshToken } = await refreshUser(req.cookies?.refreshToken);

    setAuthCookies(res, accessToken, refreshToken);

    res.status(200).json({
      success: true,
      message: 'Token refresh successful',
      data: { user },
    });
  } catch (error) {
    // Never leave stale, expired, or replayed tokens in the client's cookie jar.
    clearAuthCookies(res);
    throw error;
  }
});

export const logout = asyncHandler(async (req, res) => {
  await logoutUser(req.cookies?.refreshToken);

  clearAuthCookies(res);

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

export const forgotPassword = asyncHandler(async (req, res) => {
  await requestPasswordReset(req.body.email);

  res.status(200).json({
    success: true,
    message: 'If an account with that email exists, a password reset link has been sent.',
    data: null,
  });
});

export const resetPassword = asyncHandler(async (req, res) => {
  await resetPasswordForUser(req.params.token, req.body.password);

  clearAuthCookies(res);

  res.status(200).json({
    success: true,
    message: 'Password reset successful',
    data: null,
  });
});
