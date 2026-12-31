import { Router } from 'express';
import {
  createWebsite,
  listWebsites,
  getWebsite,
  updateWebsite,
  deleteWebsite,
} from '../controllers/websiteController.js';
import { authenticate } from '../middleware/authMiddleware.js';
import { validate } from '../middleware/validateMiddleware.js';
import {
  createWebsiteSchema,
  updateWebsiteSchema,
} from '../validators/websiteValidator.js';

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

export default router;
