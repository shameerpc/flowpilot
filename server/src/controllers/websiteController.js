import { asyncHandler } from '../utils/asyncHandler.js';
import {
  createWebsiteForUser,
  listWebsitesForUser,
  getWebsiteForUser,
  updateWebsiteForUser,
  deleteWebsiteForUser,
} from '../services/websiteService.js';
import { extractRequestContext, recordAuditLog } from '../services/auditLogService.js';

export const createWebsite = asyncHandler(async (req, res) => {
  // req.user._id comes from verified JWT/cookie auth; body fields are validated/stripped.
  const website = await createWebsiteForUser(req.user._id, req.body);

  await recordAuditLog({
    actor: req.user._id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'website.created',
    resourceType: 'website',
    resourceId: website.id,
    metadata: { name: website.name, url: website.url, status: website.status },
    ...extractRequestContext(req),
  });

  res.status(201).json({
    success: true,
    message: 'Website added successfully',
    data: { website },
  });
});

export const listWebsites = asyncHandler(async (req, res) => {
  const websites = await listWebsitesForUser(req.user._id);

  res.status(200).json({
    success: true,
    message: 'Websites retrieved successfully',
    data: { websites, count: websites.length },
  });
});

export const getWebsite = asyncHandler(async (req, res) => {
  const website = await getWebsiteForUser(req.user._id, req.params.id);

  res.status(200).json({
    success: true,
    message: 'Website retrieved successfully',
    data: { website },
  });
});

export const updateWebsite = asyncHandler(async (req, res) => {
  const website = await updateWebsiteForUser(req.user._id, req.params.id, req.body);

  await recordAuditLog({
    actor: req.user._id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'website.updated',
    resourceType: 'website',
    resourceId: website.id,
    metadata: {
      name: website.name,
      url: website.url,
      status: website.status,
      verificationStatus: website.verificationStatus,
      updatedFields: Object.keys(req.body || {}),
    },
    ...extractRequestContext(req),
  });

  res.status(200).json({
    success: true,
    message: 'Website updated successfully',
    data: { website },
  });
});

export const deleteWebsite = asyncHandler(async (req, res) => {
  const deleted = await deleteWebsiteForUser(req.user._id, req.params.id);

  await recordAuditLog({
    actor: req.user._id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'website.deleted',
    resourceType: 'website',
    resourceId: deleted.id,
    metadata: { name: deleted.name, url: deleted.url },
    ...extractRequestContext(req),
  });

  res.status(200).json({
    success: true,
    message: 'Website deleted successfully',
    data: null,
  });
});
