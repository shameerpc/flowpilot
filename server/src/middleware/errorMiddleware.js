import { ApiError } from '../utils/ApiError.js';
import { env } from '../config/env.js';

export const notFoundHandler = (req, res, next) => {
  next(new ApiError(404, `Route ${req.method} ${req.originalUrl} not found`, 'ROUTE_NOT_FOUND'));
};

export const errorHandler = (err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }

  let statusCode = err.statusCode || 500;
  let message = err.message || 'Internal server error';
  let code = err.code || 'INTERNAL_SERVER_ERROR';
  let details = err.details;

  if (err instanceof ApiError) {
    return res.status(statusCode).json({
      success: false,
      message,
      code,
      ...(details !== undefined ? { errors: details } : {}),
    });
  }

  // Fallback handling for database and library errors not already mapped to ApiError.
  if (err.code === 11000) {
    statusCode = 409;
    const isEmail = err.keyPattern?.email || err.keyValue?.email;
    code = isEmail ? 'EMAIL_EXISTS' : 'DUPLICATE_KEY';
    message = isEmail ? 'Email is already registered' : 'Resource already exists';
  } else if (err.name === 'ValidationError') {
    statusCode = 400;
    code = 'VALIDATION_ERROR';
    message = 'Validation failed';
    details = Object.values(err.errors).map((validationError) => ({
      field: validationError.path,
      message: validationError.message,
    }));
  } else if (err.name === 'CastError') {
    statusCode = 400;
    code = 'INVALID_VALUE';
    message = `Invalid value for ${err.path}`;
  } else if (err.name === 'TokenExpiredError') {
    statusCode = 401;
    code = 'TOKEN_EXPIRED';
    message = 'Token has expired';
  } else if (err.name === 'JsonWebTokenError') {
    statusCode = 401;
    code = 'INVALID_TOKEN';
    message = 'Invalid token';
  } else if (err.type === 'entity.parse.failed') {
    statusCode = 400;
    code = 'INVALID_JSON';
    message = 'Request body must contain valid JSON';
  } else if (err.type === 'entity.too.large') {
    statusCode = 413;
    code = 'PAYLOAD_TOO_LARGE';
    message = 'Request body is too large';
  } else {
    if (env.nodeEnv !== 'test') {
      console.error(err);
    }
    statusCode = 500;
    code = 'INTERNAL_SERVER_ERROR';
    message = 'Internal server error';
  }

  return res.status(statusCode).json({
    success: false,
    message,
    code,
    ...(details !== undefined ? { errors: details } : {}),
  });
};
