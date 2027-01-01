import { z } from 'zod';
import { WEBSITE_STATUSES } from '../models/Website.js';
import { WEBSITE_SCHEDULES } from '../config/plans.js';

const nameSchema = z
  .string()
  .trim()
  .min(1, 'Name is required')
  .max(100, 'Name must not exceed 100 characters');

// Syntax, protocol, SSRF, DNS, and live reachability rules run in urlSafety via
// websiteService so they apply on every code path. These schemas enforce types/lengths
// and reject server-controlled fields (user, normalizedUrl, verificationStatus, lastAuditAt).
export const createWebsiteSchema = z.strictObject({
  name: nameSchema,
  url: z
    .string()
    .trim()
    .min(1, 'URL is required')
    .max(2048, 'URL must not exceed 2048 characters'),
  status: z.enum([...WEBSITE_STATUSES]).optional().default('active'),
  schedule: z.enum([...WEBSITE_SCHEDULES]).optional(),
});

export const updateWebsiteSchema = z
  .strictObject({
    name: nameSchema.optional(),
    url: z
      .string()
      .trim()
      .min(1, 'URL is required')
      .max(2048, 'URL must not exceed 2048 characters')
      .optional(),
    status: z.enum([...WEBSITE_STATUSES]).optional(),
    schedule: z.enum([...WEBSITE_SCHEDULES]).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field (name, url, status, schedule) must be provided',
  });
