import { Router } from 'express';
import {
  createWebsite,
  listWebsites,
  getWebsite,
  updateWebsite,
  deleteWebsite,
} from '../controllers/websiteController.js';
import {
  generateSuggestions,
  listSuggestions,
} from '../controllers/aiSuggestionController.js';
import {
  triggerWebsiteAudit,
  getWebsiteAudits,
  getWebsiteAuditById,
} from '../controllers/auditController.js';
import { authenticate } from '../middleware/authMiddleware.js';
import { aiSuggestionsLimiter } from '../middleware/rateLimitMiddleware.js';
import { validate } from '../middleware/validateMiddleware.js';
import {
  createWebsiteSchema,
  updateWebsiteSchema,
} from '../validators/websiteValidator.js';
import { generateSuggestionsSchema } from '../validators/aiSuggestionValidator.js';

const router = Router();

// Every website route requires authentication.
router.use(authenticate);

// Website limit enforcement lives inside createWebsiteForUser's per-user lock so
// concurrent requests cannot race past check-then-insert (unlike a pre-check alone).
router.post('/', validate(createWebsiteSchema), createWebsite);
router.get('/', listWebsites);
router.get('/:id', getWebsite);
router.patch('/:id', validate(updateWebsiteSchema), updateWebsite);
router.delete('/:id', deleteWebsite);

router.post(
  '/:id/suggestions',
  aiSuggestionsLimiter,
  validate(generateSuggestionsSchema),
  generateSuggestions
);
router.get('/:id/suggestions', listSuggestions);

router.post('/:id/audits', triggerWebsiteAudit);
router.get('/:id/audits', getWebsiteAudits);
router.get('/:id/audits/:runId', getWebsiteAuditById);

export default router;
