import { z } from 'zod';
import { AUDIT_RESOURCE_TYPES, AUDIT_STATUSES } from '../models/AuditLog.js';

export const listAuditLogsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  action: z.string().trim().max(100).optional(),
  resourceType: z.enum([...AUDIT_RESOURCE_TYPES]).optional(),
  status: z.enum([...AUDIT_STATUSES]).optional(),
});
