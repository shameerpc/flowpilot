import { asyncHandler } from '../utils/asyncHandler.js';
import {
  getAvailablePlans,
  getCurrentSubscription,
  upgradeSubscriptionPlan,
} from '../services/subscriptionService.js';
import { extractRequestContext, recordAuditLog } from '../services/auditLogService.js';

export const getPlans = asyncHandler(async (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Available plans retrieved successfully',
    data: { plans: getAvailablePlans() },
  });
});

export const getMySubscription = asyncHandler(async (req, res) => {
  const subscription = await getCurrentSubscription(req.user._id);

  res.status(200).json({
    success: true,
    message: 'Subscription retrieved successfully',
    data: { subscription },
  });
});

export const upgradeSubscription = asyncHandler(async (req, res) => {
  const subscription = await upgradeSubscriptionPlan(req.user._id, {
    plan: req.body.plan,
    billingCycle: req.body.billingCycle,
  });

  await recordAuditLog({
    actor: req.user._id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'subscription.upgraded',
    resourceType: 'subscription',
    resourceId: subscription.id,
    metadata: {
      plan: subscription.plan,
      billingCycle: subscription.billingCycle,
      status: subscription.status,
      paymentProvider: subscription.paymentProvider,
    },
    ...extractRequestContext(req),
  });

  res.status(200).json({
    success: true,
    message: 'Subscription updated successfully (development simulation)',
    data: { subscription },
  });
});
