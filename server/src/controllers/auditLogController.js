import { asyncHandler } from '../utils/asyncHandler.js';
import { ApiError } from '../utils/ApiError.js';
import { listAuditLogsForUser } from '../services/auditLogService.js';
import { listAuditLogsQuerySchema } from '../validators/auditLogValidator.js';

export const getMyAuditLogs = asyncHandler(async (req, res) => {
  const parsed = listAuditLogsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'query',
      message: issue.message,
    }));
    throw new ApiError(400, 'Validation failed', 'VALIDATION_ERROR', details);
  }

  const result = await listAuditLogsForUser(req.user._id, parsed.data);

  res.status(200).json({
    success: true,
    message: 'Audit logs retrieved successfully',
    data: result,
  });
});
