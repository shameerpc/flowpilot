import { z } from 'zod';
import { PLAN_IDS, BILLING_CYCLES } from '../config/plans.js';

// Strict so forged payment/status/endDate fields are rejected rather than applied.
// Only plan and billingCycle can be requested, and only in non-production simulation.
export const upgradeSubscriptionSchema = z.strictObject({
  plan: z.enum([...PLAN_IDS], {
    error: 'Plan must be one of: free, pro, business',
  }),
  billingCycle: z
    .enum([...BILLING_CYCLES], {
      error: 'Billing cycle must be monthly or yearly',
    })
    .optional()
    .default('monthly'),
});
