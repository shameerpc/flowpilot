// Centralized subscription plan configuration. Edit limits here in one place only.
export const PLANS = Object.freeze({
  free: Object.freeze({
    id: 'free',
    name: 'Free',
    maxWebsites: 1,
    monthlyAudits: 5,
  }),
  pro: Object.freeze({
    id: 'pro',
    name: 'Pro',
    maxWebsites: 10,
    monthlyAudits: 100,
  }),
  business: Object.freeze({
    id: 'business',
    name: 'Business',
    maxWebsites: 50,
    monthlyAudits: 500,
  }),
});

export const DEFAULT_PLAN_ID = 'free';

export const PLAN_IDS = Object.freeze(Object.keys(PLANS));

export const SUBSCRIPTION_STATUSES = Object.freeze(['active', 'cancelled', 'expired']);
export const BILLING_CYCLES = Object.freeze(['monthly', 'yearly']);

export const isValidPlanId = (plan) =>
  typeof plan === 'string' && Object.prototype.hasOwnProperty.call(PLANS, plan);

// Falls back to the free plan if an unknown/invalid plan key is ever encountered.
export const getPlanConfig = (plan) =>
  isValidPlanId(plan) ? PLANS[plan] : PLANS[DEFAULT_PLAN_ID];

export const listPlans = () => PLAN_IDS.map((id) => ({ ...PLANS[id] }));
