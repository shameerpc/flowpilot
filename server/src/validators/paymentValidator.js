import { z } from 'zod';
import { PAID_PLAN_IDS, BILLING_CYCLES } from '../config/plans.js';

// Strict schema: amount, currency, and status are ALWAYS computed server-side.
export const createOrderSchema = z.strictObject({
  plan: z.enum([...PAID_PLAN_IDS], {
    error: 'Plan must be one of: pro, business',
  }),
  billingCycle: z
    .enum([...BILLING_CYCLES], {
      error: 'Billing cycle must be monthly or yearly',
    })
    .optional()
    .default('monthly'),
});

export const verifyPaymentSchema = z.strictObject({
  razorpay_order_id: z.string().trim().min(1, 'Order ID is required').max(100),
  razorpay_payment_id: z.string().trim().min(1, 'Payment ID is required').max(100),
  razorpay_signature: z.string().trim().min(1, 'Payment signature is required').max(256),
});

export const cancelPaymentSchema = z.strictObject({
  razorpay_order_id: z.string().trim().min(1, 'Order ID is required').max(100),
  status: z.enum(['cancelled', 'failed']).optional().default('cancelled'),
  reason: z.string().trim().max(300).optional(),
  code: z.string().trim().max(100).optional(),
});

export const mockConfirmPaymentSchema = z.strictObject({
  orderId: z.string().trim().min(1, 'Order ID is required').max(100),
  outcome: z.enum(['success', 'failed', 'cancelled']).optional().default('success'),
  reason: z.string().trim().max(300).optional(),
  code: z.string().trim().max(100).optional(),
});

export const listPaymentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(1000).optional().default(1),
  limit: z.coerce.number().int().min(1).max(50).optional().default(10),
});
