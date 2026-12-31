import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Website from '../models/Website.js';
import Subscription from '../models/Subscription.js';
import AiSuggestion from '../models/AiSuggestion.js';
import { checkWebsiteLimit, resolveEffectiveAccess } from './subscriptionService.js';
import { normalizeAndValidateWebsiteUrl } from '../utils/urlSafety.js';
import { ApiError } from '../utils/ApiError.js';
import {
  createWebsiteSchema,
  updateWebsiteSchema,
} from '../validators/websiteValidator.js';

const DUPLICATE_KEY_CODE = 11000;
const LOCK_LEASE_MS = 30_000;
const MAX_LOCK_WAIT_MS = 15_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const formatValidationIssues = (result) =>
  result.error.issues.map((issue) => ({
    field: issue.path.join('.') || 'body',
    message: issue.message,
  }));

const assertValidObjectId = (id) => {
  if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
    throw new ApiError(404, 'Website not found', 'WEBSITE_NOT_FOUND');
  }
};

const toPublicWebsite = (doc) => ({
  id: doc._id.toString(),
  user: doc.user.toString(),
  name: doc.name,
  url: doc.url,
  normalizedUrl: doc.normalizedUrl,
  status: doc.status,
  verificationStatus: doc.verificationStatus,
  lastAuditAt: doc.lastAuditAt,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
});

const isDuplicateKeyError = (error) => error?.code === DUPLICATE_KEY_CODE;

// Short-lived per-user lease on the user's singleton Subscription document.
// Serializes count + insert on standalone MongoDB (no multi-document transactions
// required) while still counting real Website documents to prevent counter drift.
const acquireWebsiteCreationLock = async (userId) => {
  const token = crypto.randomUUID();
  const deadline = Date.now() + MAX_LOCK_WAIT_MS;

  while (Date.now() < deadline) {
    const now = new Date();
    const leaseUntil = new Date(now.getTime() + LOCK_LEASE_MS);

    const acquired = await Subscription.findOneAndUpdate(
      {
        user: userId,
        $or: [
          { websiteLockUntil: { $exists: false } },
          { websiteLockUntil: null },
          { websiteLockUntil: { $lte: now } },
        ],
      },
      { $set: { websiteLockToken: token, websiteLockUntil: leaseUntil } },
      { returnDocument: 'after', projection: { _id: 1 } }
    );

    if (acquired) return token;

    await sleep(15 + Math.floor(Math.random() * 20));
  }

  throw new ApiError(
    503,
    'Website creation is temporarily busy, please try again shortly',
    'WEBSITE_CREATE_BUSY'
  );
};

const releaseWebsiteCreationLock = async (userId, token) => {
  try {
    // Match token so we never release a lock that was re-acquired after lease expiry.
    await Subscription.updateOne(
      { user: userId, websiteLockToken: token },
      { $set: { websiteLockToken: null, websiteLockUntil: null } }
    );
  } catch {
    // Lease TTL expires automatically; never mask the request outcome on unlock errors.
  }
};

// SSRF + normalization run BEFORE acquiring the creation lock so network DNS latency
// never holds a user's lock. Only backend-provided options.lookup may override DNS
// resolution (used by server-side callers/tests, never from HTTP req data).
export const createWebsiteForUser = async (userId, data, options = {}) => {
  const parsed = createWebsiteSchema.safeParse(data);
  if (!parsed.success) {
    throw new ApiError(
      400,
      'Validation failed',
      'VALIDATION_ERROR',
      formatValidationIssues(parsed)
    );
  }

  const { name, url: rawUrl, status } = parsed.data;

  // 1. Validate and normalize URL + SSRF/DNS checks (no crawling or HTTP requests).
  const { url, normalizedUrl } = await normalizeAndValidateWebsiteUrl(rawUrl, {
    lookup: options.lookup,
  });

  // Fast-path duplicate check before lock/limit work. Duplicate URLs return 409
  // even when the account is already at its plan website limit.
  const existingDuplicate = await Website.exists({ user: userId, normalizedUrl });
  if (existingDuplicate) {
    throw new ApiError(
      409,
      'This website is already registered in your account',
      'WEBSITE_EXISTS'
    );
  }

  // 2. Ensure the user's Subscription document exists before using it as lock store.
  await resolveEffectiveAccess(userId);

  const lockToken = await acquireWebsiteCreationLock(userId);
  try {
    // 3. Re-check duplicates and plan limit INSIDE the per-user lock so concurrent
    // requests are serialized. Plan limits come from subscriptionService only.
    const duplicateInLock = await Website.exists({ user: userId, normalizedUrl });
    if (duplicateInLock) {
      throw new ApiError(
        409,
        'This website is already registered in your account',
        'WEBSITE_EXISTS'
      );
    }

    await checkWebsiteLimit(
      userId,
      async () => Website.countDocuments({ user: userId })
    );

    // 4. Insert with user strictly from authenticated context. Unique compound index
    // (user, normalizedUrl) provides a second layer of duplicate protection.
    const website = await Website.create({
      user: userId,
      name,
      url,
      normalizedUrl,
      status,
      verificationStatus: 'pending',
      lastAuditAt: null,
    });

    return toPublicWebsite(website);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new ApiError(
        409,
        'This website is already registered in your account',
        'WEBSITE_EXISTS'
      );
    }
    throw error;
  } finally {
    await releaseWebsiteCreationLock(userId, lockToken);
  }
};

export const listWebsitesForUser = async (userId) => {
  const docs = await Website.find({ user: userId }).sort({ createdAt: -1, _id: -1 }).lean();
  return docs.map(toPublicWebsite);
};

export const getWebsiteForUser = async (userId, websiteId) => {
  assertValidObjectId(websiteId);

  const website = await Website.findOne({ _id: websiteId, user: userId }).lean();
  if (!website) {
    throw new ApiError(404, 'Website not found', 'WEBSITE_NOT_FOUND');
  }

  return toPublicWebsite(website);
};

export const updateWebsiteForUser = async (userId, websiteId, data, options = {}) => {
  assertValidObjectId(websiteId);

  const parsed = updateWebsiteSchema.safeParse(data);
  if (!parsed.success) {
    throw new ApiError(
      400,
      'Validation failed',
      'VALIDATION_ERROR',
      formatValidationIssues(parsed)
    );
  }

  // Scope initial lookup to owner so non-owners never learn whether the ID exists.
  const existing = await Website.findOne({ _id: websiteId, user: userId }).lean();
  if (!existing) {
    throw new ApiError(404, 'Website not found', 'WEBSITE_NOT_FOUND');
  }

  const updates = {};
  if (parsed.data.name !== undefined) updates.name = parsed.data.name;
  if (parsed.data.status !== undefined) updates.status = parsed.data.status;

  if (parsed.data.url !== undefined) {
    const { url, normalizedUrl } = await normalizeAndValidateWebsiteUrl(parsed.data.url, {
      lookup: options.lookup,
    });
    if (normalizedUrl !== existing.normalizedUrl) {
      updates.url = url;
      updates.normalizedUrl = normalizedUrl;
      // A changed URL must go through verification again.
      updates.verificationStatus = 'pending';
    }
  }

  if (Object.keys(updates).length === 0) {
    return toPublicWebsite(existing);
  }

  try {
    const updated = await Website.findOneAndUpdate(
      { _id: websiteId, user: userId },
      { $set: updates },
      { returnDocument: 'after', runValidators: true }
    ).lean();

    if (!updated) {
      throw new ApiError(404, 'Website not found', 'WEBSITE_NOT_FOUND');
    }

    return toPublicWebsite(updated);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new ApiError(
        409,
        'This website is already registered in your account',
        'WEBSITE_EXISTS'
      );
    }
    throw error;
  }
};

export const deleteWebsiteForUser = async (userId, websiteId) => {
  assertValidObjectId(websiteId);

  const deleted = await Website.findOneAndDelete({ _id: websiteId, user: userId }).lean();
  if (!deleted) {
    throw new ApiError(404, 'Website not found', 'WEBSITE_NOT_FOUND');
  }

  // Clean up associated AI suggestion history so orphaned records do not accumulate.
  await AiSuggestion.deleteMany({ website: deleted._id, user: userId });

  return toPublicWebsite(deleted);
};
