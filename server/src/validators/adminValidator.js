import { z } from 'zod';
import { PLAN_IDS, PAID_PLAN_IDS, SUBSCRIPTION_STATUSES, BILLING_CYCLES } from '../config/plans.js';
import { WEBSITE_STATUSES, WEBSITE_VERIFICATION_STATUSES } from '../models/Website.js';
import { PAYMENT_STATUSES } from '../models/Payment.js';
import { AUDIT_RESOURCE_TYPES, AUDIT_STATUSES } from '../models/AuditLog.js';

const paginationFields = {
  page: z.coerce.number().int().min(1).max(10000).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
};

export const adminUsersQuerySchema = z.object({
  ...paginationFields,
  search: z.string().trim().max(100).optional(),
  role: z.enum(['user', 'admin']).optional(),
  isActive: z.enum(['true', 'false']).optional(),
  plan: z.enum([...PLAN_IDS]).optional(),
});

export const adminUpdateUserStatusSchema = z.strictObject({
  isActive: z.boolean({ error: 'isActive must be a boolean' }),
});

export const adminWebsitesQuerySchema = z.object({
  ...paginationFields,
  search: z.string().trim().max(100).optional(),
  status: z.enum([...WEBSITE_STATUSES]).optional(),
  verificationStatus: z.enum([...WEBSITE_VERIFICATION_STATUSES]).optional(),
});

export const adminSubscriptionsQuerySchema = z.object({
  ...paginationFields,
  plan: z.enum([...PLAN_IDS]).optional(),
  status: z.enum([...SUBSCRIPTION_STATUSES]).optional(),
  billingCycle: z.enum([...BILLING_CYCLES]).optional(),
});

export const adminPaymentsQuerySchema = z.object({
  ...paginationFields,
  status: z.enum([...PAYMENT_STATUSES]).optional(),
  plan: z.enum([...PAID_PLAN_IDS]).optional(),
  billingCycle: z.enum([...BILLING_CYCLES]).optional(),
});

export const adminAuditLogsQuerySchema = z.object({
  ...paginationFields,
  action: z.string().trim().max(100).optional(),
  resourceType: z.enum([...AUDIT_RESOURCE_TYPES]).optional(),
  status: z.enum([...AUDIT_STATUSES]).optional(),
  actor: z.string().trim().max(50).optional(),
});
