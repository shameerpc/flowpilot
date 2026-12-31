import { Router } from 'express';
import {
  getMySubscription,
  upgradeSubscription,
} from '../controllers/subscriptionController.js';
import { authenticate } from '../middleware/authMiddleware.js';
import { requireUpgradeSimulationAllowed } from '../middleware/subscriptionMiddleware.js';
import { validate } from '../middleware/validateMiddleware.js';
import { upgradeSubscriptionSchema } from '../validators/subscriptionValidator.js';

const router = Router();

router.get('/me', authenticate, getMySubscription);
router.post(
  '/upgrade',
  requireUpgradeSimulationAllowed,
  authenticate,
  validate(upgradeSubscriptionSchema),
  upgradeSubscription
);

export default router;
