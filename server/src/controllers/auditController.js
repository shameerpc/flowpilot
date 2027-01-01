import { asyncHandler } from '../utils/asyncHandler.js';
import { ApiError } from '../utils/ApiError.js';
import { getWebsiteForUser } from '../services/websiteService.js';
import {
  enqueueAuditRun,
  listAuditRunsForWebsite,
  getAuditRunDetail,
} from '../services/auditService.js';
import { extractRequestContext, recordAuditLog } from '../services/auditLogService.js';

export const triggerWebsiteAudit = asyncHandler(async (req, res) => {
  const website = await getWebsiteForUser(req.user._id, req.params.id);
  const { run, created } = await enqueueAuditRun(req.user._id, website, {
    trigger: 'manual',
  });

  if (created) {
    await recordAuditLog({
      actor: req.user._id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'audit.enqueued',
      resourceType: 'website',
      resourceId: website.id,
      metadata: { auditRunId: run.id, trigger: 'manual', priority: run.priority },
      ...extractRequestContext(req),
    });
  }

  // Never execute crawl inside HTTP handler; return 202 Accepted for worker execution.
  res.status(202).json({
    success: true,
    message: created
      ? 'Website audit queued for background execution'
      : 'An audit for this website is already queued',
    data: { run, duplicate: !created },
  });
});

export const getWebsiteAudits = asyncHandler(async (req, res) => {
  const page = Number(req.query.page || 1);
  const limit = Number(req.query.limit || 10);
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new ApiError(400, 'Invalid pagination parameters (page >= 1, 1 <= limit <= 50)', 'VALIDATION_ERROR');
  }

  const result = await listAuditRunsForWebsite(req.user._id, req.params.id, { page, limit });

  res.status(200).json({
    success: true,
    message: 'Audit history retrieved successfully',
    data: result,
  });
});

export const getWebsiteAuditById = asyncHandler(async (req, res) => {
  const run = await getAuditRunDetail(req.user._id, req.params.id, req.params.runId);

  res.status(200).json({
    success: true,
    message: 'Audit report retrieved successfully',
    data: { run },
  });
});
