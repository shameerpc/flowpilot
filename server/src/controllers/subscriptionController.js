import { asyncHandler } from '../utils/asyncHandler.js';
import {
  getAvailablePlans,
  getCurrentSubscription,
  upgradeSubscriptionPlan,
} from '../services/subscriptionService.js';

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

  res.status(200).json({
    success: true,
    message: 'Subscription updated successfully (development simulation)',
    data: { subscription },
  });
});
