import AuditLog from '../models/AuditLog.js';
import { env } from '../config/env.js';

const SENSITIVE_KEY_PATTERN =
  /password|token|secret|cookie|authorization|signature|apikey|api_key|cvv|cardnumber|card_number|pan/i;
const MAX_METADATA_DEPTH = 3;
const MAX_STRING_LENGTH = 500;
const MAX_ARRAY_ITEMS = 20;

const sanitizeValue = (value, depth) => {
  if (value === null || value === undefined) return value;
  if (typeof value === 'boolean' || typeof value === 'number') {
    return Number.isFinite(value) || typeof value === 'boolean' ? value : String(value);
  }
  if (typeof value === 'string') {
    return value.length > MAX_STRING_LENGTH ? `${value.slice(0, MAX_STRING_LENGTH)}…` : value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (depth >= MAX_METADATA_DEPTH) {
    return '[Truncated]';
  }
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_ITEMS).map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    return sanitizeMetadata(value, depth + 1);
  }
  return String(value);
};

export const sanitizeMetadata = (metadata, depth = 0) => {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return {};
  }

  const sanitized = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      continue;
    }
    if (value === undefined) {
      continue;
    }
    sanitized[key] = sanitizeValue(value, depth);
  }
  return sanitized;
};

export const extractRequestContext = (req) => {
  const rawIp = req?.ip || req?.socket?.remoteAddress || null;
  const rawUserAgent = req?.headers?.['user-agent'] || null;

  return {
    ipAddress: typeof rawIp === 'string' && rawIp.trim() ? rawIp.trim().slice(0, 100) : null,
    userAgent:
      typeof rawUserAgent === 'string' && rawUserAgent.trim()
        ? rawUserAgent.trim().slice(0, 512)
        : null,
  };
};

const toPublicAuditLog = (doc) => ({
  id: doc._id.toString(),
  actor: doc.actor ? doc.actor.toString() : null,
  actorEmail: doc.actorEmail ?? null,
  actorRole: doc.actorRole ?? null,
  action: doc.action,
  resourceType: doc.resourceType,
  resourceId: doc.resourceId ?? null,
  status: doc.status,
  metadata: doc.metadata && typeof doc.metadata === 'object' ? doc.metadata : {},
  ipAddress: doc.ipAddress ?? null,
  userAgent: doc.userAgent ?? null,
  createdAt: doc.createdAt,
});

// Safe append-only writer. Never throws so audit failures cannot break primary requests.
export const recordAuditLog = async ({
  actor = null,
  actorEmail = null,
  actorRole = null,
  action,
  resourceType,
  resourceId = null,
  status = 'success',
  metadata = {},
  ipAddress = null,
  userAgent = null,
}) => {
  if (!action || !resourceType) {
    return null;
  }

  try {
    const entry = await AuditLog.create({
      actor: actor || null,
      actorEmail: typeof actorEmail === 'string' ? actorEmail.trim().toLowerCase() : null,
      actorRole: actorRole || null,
      action,
      resourceType,
      resourceId: resourceId !== null && resourceId !== undefined ? String(resourceId) : null,
      status,
      metadata: sanitizeMetadata(metadata),
      ipAddress: ipAddress || null,
      userAgent: userAgent || null,
    });

    return toPublicAuditLog(entry);
  } catch (error) {
    if (env.nodeEnv !== 'test') {
      console.error(`Audit log write failed (${action}): ${error.message}`);
    }
    return null;
  }
};

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const buildFilter = ({ actor, action, resourceType, status } = {}) => {
  const filter = {};
  if (actor !== undefined) {
    filter.actor = actor;
  }
  if (resourceType) {
    filter.resourceType = resourceType;
  }
  if (status) {
    filter.status = status;
  }
  if (action && action.trim()) {
    filter.action = { $regex: escapeRegex(action.trim()), $options: 'i' };
  }
  return filter;
};

const queryAuditLogs = async (filter, { page = 1, limit = 20 } = {}) => {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  const skip = (safePage - 1) * safeLimit;

  const [docs, total] = await Promise.all([
    AuditLog.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(safeLimit)
      .lean(),
    AuditLog.countDocuments(filter),
  ]);

  const totalPages = total === 0 ? 1 : Math.ceil(total / safeLimit);

  return {
    logs: docs.map(toPublicAuditLog),
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages,
    },
  };
};

// Strictly scoped to the authenticated user's own activity logs.
export const listAuditLogsForUser = async (userId, query = {}) => {
  const filter = buildFilter({
    actor: userId,
    action: query.action,
    resourceType: query.resourceType,
    status: query.status,
  });

  return queryAuditLogs(filter, query);
};

// Unscoped query helper reserved for admin-protected routes (never expose to ordinary users).
export const listAllAuditLogs = async (query = {}) => {
  const filter = buildFilter({
    actor: query.actor,
    action: query.action,
    resourceType: query.resourceType,
    status: query.status,
  });

  return queryAuditLogs(filter, query);
};
