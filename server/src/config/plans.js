// Centralized subscription plan configuration. Edit limits and pricing here in one place only.
// Amounts in `pricing` are in INR paise (100 paise = ₹1). Test Mode initial pricing only.
export const CURRENCY = 'INR';

export const PLANS = Object.freeze({
  free: Object.freeze({
    id: 'free',
    name: 'Free',
    maxWebsites: 1,
    monthlyAudits: 5,
    currency: CURRENCY,
    pricing: Object.freeze({
      monthly: 0,
      yearly: 0,
    }),
  }),
  pro: Object.freeze({
    id: 'pro',
    name: 'Pro',
    maxWebsites: 10,
    monthlyAudits: 100,
    currency: CURRENCY,
    pricing: Object.freeze({
      monthly: 49900, // ₹499
      yearly: 499000, // ₹4,990
    }),
  }),
  business: Object.freeze({
    id: 'business',
    name: 'Business',
    maxWebsites: 50,
    monthlyAudits: 500,
    currency: CURRENCY,
    pricing: Object.freeze({
      monthly: 149900, // ₹1,499
      yearly: 1499000, // ₹14,990
    }),
  }),
});

export const DEFAULT_PLAN_ID = 'free';

export const PLAN_IDS = Object.freeze(Object.keys(PLANS));
export const PAID_PLAN_IDS = Object.freeze(['pro', 'business']);

export const SUBSCRIPTION_STATUSES = Object.freeze(['active', 'cancelled', 'expired']);
export const BILLING_CYCLES = Object.freeze(['monthly', 'yearly']);

export const isValidPlanId = (plan) =>
  typeof plan === 'string' && Object.prototype.hasOwnProperty.call(PLANS, plan);

export const isPaidPlanId = (plan) =>
  typeof plan === 'string' && PAID_PLAN_IDS.includes(plan);

// Falls back to the free plan if an unknown/invalid plan key is ever encountered.
export const getPlanConfig = (plan) =>
  isValidPlanId(plan) ? PLANS[plan] : PLANS[DEFAULT_PLAN_ID];

export const getPlanPricePaise = (plan, billingCycle = 'monthly') => {
  if (!isValidPlanId(plan) || !BILLING_CYCLES.includes(billingCycle)) {
    return null;
  }
  return PLANS[plan].pricing[billingCycle];
};

export const listPlans = () =>
  PLAN_IDS.map((id) => ({
    ...PLANS[id],
    pricing: { ...PLANS[id].pricing },
  }));
