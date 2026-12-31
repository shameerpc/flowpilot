import { asyncHandler } from '../utils/asyncHandler.js';
import { ApiError } from '../utils/ApiError.js';
import {
  assertUpgradeSimulationAllowed,
  checkWebsiteLimit,
  checkMonthlyAuditLimit,
  consumeMonthlyAudits,
} from '../services/subscriptionService.js';

// Blocks development-only subscription upgrades in production before auth/body work.
export const requireUpgradeSimulationAllowed = (req, res, next) => {
  try {
    assertUpgradeSimulationAllowed();
    return next();
  } catch (error) {
    return next(error);
  }
};

const normalizeWebsiteOptions = (options) => {
  if (typeof options === 'function') {
    return { countWebsites: options, additional: 1 };
  }
  if (!options) {
    return { countWebsites: undefined, additional: 1 };
  }
  if (typeof options.countDocuments === 'function') {
    return { countWebsites: options, additional: 1 };
  }
  return {
    countWebsites: options.countWebsites,
    additional: options.additional ?? 1,
  };
};

// Reusable website limit middleware. Pass a Mongoose model, a counter function
// receiving the authenticated userId, or an options object { countWebsites, additional }.
// Omitting countWebsites falls back to the registered Website model (fails closed otherwise).
export const enforceWebsiteLimit = (options) => {
  const normalized = normalizeWebsiteOptions(options);

  return asyncHandler(async (req, res, next) => {
    if (!req.user?._id) {
      throw new ApiError(401, 'Authentication required', 'UNAUTHORIZED');
    }

    const additional =
      typeof normalized.additional === 'function'
        ? normalized.additional(req)
        : normalized.additional;

    const result = await checkWebsiteLimit(req.user._id, normalized.countWebsites, {
      additional,
    });

    res.locals.websiteLimit = result;
    return next();
  });
};

// Reusable monthly audit limit middleware. By default it atomically consumes the
// audit quota before allowing the handler to run (so direct API calls cannot bypass
// usage tracking). Pass { consume: false } for a read-only pre-check, or { amount }.
export const enforceMonthlyAuditLimit = (options = {}) => {
  const normalized =
    typeof options === 'number' ? { amount: options } : options ?? {};
  const consume = normalized.consume !== false;

  return asyncHandler(async (req, res, next) => {
    if (!req.user?._id) {
      throw new ApiError(401, 'Authentication required', 'UNAUTHORIZED');
    }

    const amount = normalized.amount ?? 1;
    const result = consume
      ? await consumeMonthlyAudits(req.user._id, { amount })
      : await checkMonthlyAuditLimit(req.user._id, { amount });

    res.locals.auditUsage = result;
    return next();
  });
};
