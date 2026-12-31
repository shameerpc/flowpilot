import mongoose from 'mongoose';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ApiError } from '../utils/ApiError.js';
import {
  getAdminOverview,
  listAdminUsers,
  getAdminUserDetail,
  updateAdminUserStatus,
  listAdminWebsites,
  listAdminSubscriptions,
  listAdminPayments,
  getAdminCronStatus,
} from '../services/adminService.js';
import {
  listAllAuditLogs,
  extractRequestContext,
  recordAuditLog,
} from '../services/auditLogService.js';
import {
  adminUsersQuerySchema,
  adminWebsitesQuerySchema,
  adminSubscriptionsQuerySchema,
  adminPaymentsQuerySchema,
  adminAuditLogsQuerySchema,
} from '../validators/adminValidator.js';

const parseQuery = (schema, query) => {
  const parsed = schema.safeParse(query);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'query',
      message: issue.message,
    }));
    throw new ApiError(400, 'Validation failed', 'VALIDATION_ERROR', details);
  }
  return parsed.data;
};

export const getOverview = asyncHandler(async (req, res) => {
  const overview = await getAdminOverview();
  res.status(200).json({
    success: true,
    message: 'Admin overview retrieved successfully',
    data: { overview },
  });
});

export const getUsers = asyncHandler(async (req, res) => {
  const query = parseQuery(adminUsersQuerySchema, req.query);
  const result = await listAdminUsers(query);
  res.status(200).json({
    success: true,
    message: 'Users retrieved successfully',
    data: result,
  });
});

export const getUser = asyncHandler(async (req, res) => {
  const result = await getAdminUserDetail(req.params.id);
  res.status(200).json({
    success: true,
    message: 'User details retrieved successfully',
    data: result,
  });
});

export const setUserStatus = asyncHandler(async (req, res) => {
  const result = await updateAdminUserStatus(
    req.user._id,
    req.params.id,
    req.body.isActive
  );

  await recordAuditLog({
    actor: req.user._id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: result.user.isActive ? 'admin.user_activated' : 'admin.user_deactivated',
    resourceType: 'user',
    resourceId: result.user.id,
    metadata: {
      targetEmail: result.user.email,
      isActive: result.user.isActive,
      revokedSessions: result.revokedSessions,
    },
    ...extractRequestContext(req),
  });

  res.status(200).json({
    success: true,
    message: result.user.isActive
      ? 'User account activated successfully'
      : 'User account deactivated successfully',
    data: result,
  });
});

export const getWebsites = asyncHandler(async (req, res) => {
  const query = parseQuery(adminWebsitesQuerySchema, req.query);
  const result = await listAdminWebsites(query);
  res.status(200).json({
    success: true,
    message: 'Websites retrieved successfully',
    data: result,
  });
});

export const getSubscriptions = asyncHandler(async (req, res) => {
  const query = parseQuery(adminSubscriptionsQuerySchema, req.query);
  const result = await listAdminSubscriptions(query);
  res.status(200).json({
    success: true,
    message: 'Subscriptions retrieved successfully',
    data: result,
  });
});

export const getPayments = asyncHandler(async (req, res) => {
  const query = parseQuery(adminPaymentsQuerySchema, req.query);
  const result = await listAdminPayments(query);
  res.status(200).json({
    success: true,
    message: 'Payments retrieved successfully',
    data: result,
  });
});

export const getAuditLogs = asyncHandler(async (req, res) => {
  const query = parseQuery(adminAuditLogsQuerySchema, req.query);
  const filters = {
    page: query.page,
    limit: query.limit,
    action: query.action,
    resourceType: query.resourceType,
    status: query.status,
  };
  if (query.actor) {
    if (!mongoose.isValidObjectId(query.actor)) {
      throw new ApiError(400, 'Invalid actor ID', 'VALIDATION_ERROR');
    }
    filters.actor = query.actor;
  }

  const result = await listAllAuditLogs(filters);
  res.status(200).json({
    success: true,
    message: 'Admin audit logs retrieved successfully',
    data: result,
  });
});

export const getCronStatus = asyncHandler(async (req, res) => {
  const status = await getAdminCronStatus();
  res.status(200).json({
    success: true,
    message: 'Cron status retrieved successfully',
    data: { cron: status },
  });
});
