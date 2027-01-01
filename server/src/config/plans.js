// Centralized subscription plan configuration. Edit limits and pricing here in one place only.
// Amounts in `pricing` are in INR paise (100 paise = ₹1). Test Mode initial pricing only.
export const CURRENCY = 'INR';

export const WEBSITE_SCHEDULES = Object.freeze(['daily', 'hourly', 'every_15m']);

export const SCHEDULE_MINUTES = Object.freeze({
  daily: 1440,
  hourly: 60,
  every_15m: 15,
});

export const PLANS = Object.freeze({
  free: Object.freeze({
    id: 'free',
    name: 'Free',
    maxWebsites: 1,
    monthlyAudits: 5,
    shortestScheduleMinutes: 1440, // Daily
    aiSuggestions: false,
    queuePriority: 1,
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
    shortestScheduleMinutes: 60, // Hourly
    aiSuggestions: true,
    queuePriority: 2,
    currency: CURRENCY,
    pricing: Object.freeze({
      monthly: 49900, // ₹499
      yearly: 499000, // ₹4,990
    }),
  }),
  business: Object.freeze({
    id: 'business',
    name: 'Business',
    maxWebsites: null, // Unlimited
    monthlyAudits: 500,
    shortestScheduleMinutes: 15, // Every 15 min
    aiSuggestions: true,
    queuePriority: 3,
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

export const getShortestScheduleForPlan = (plan) => {
  const minutes = getPlanConfig(plan).shortestScheduleMinutes;
  if (minutes <= 15) return 'every_15m';
  if (minutes <= 60) return 'hourly';
  return 'daily';
};

export const isScheduleAllowedForPlan = (plan, schedule) => {
  const minutes = SCHEDULE_MINUTES[schedule];
  if (!minutes) return false;
  return minutes >= getPlanConfig(plan).shortestScheduleMinutes;
};

export const clampScheduleForPlan = (plan, schedule) => {
  if (isScheduleAllowedForPlan(plan, schedule)) return schedule;
  return getShortestScheduleForPlan(plan);
};

export const listPlans = () =>
  PLAN_IDS.map((id) => ({
    ...PLANS[id],
    pricing: { ...PLANS[id].pricing },
  }));
