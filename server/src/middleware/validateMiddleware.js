import { ApiError } from '../utils/ApiError.js';

export const validate = (schema) => (req, res, next) => {
  const result = schema.safeParse(req.body);

  if (!result.success) {
    const details = result.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      message: issue.message,
    }));

    return next(new ApiError(400, 'Validation failed', 'VALIDATION_ERROR', details));
  }

  // Replace the body with parsed data so unvalidated fields (e.g. role) are stripped.
  req.body = result.data;
  return next();
};
