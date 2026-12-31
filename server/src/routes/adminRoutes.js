import { Router } from 'express';
import {
  getOverview,
  getUsers,
  getUser,
  setUserStatus,
  getWebsites,
  getSubscriptions,
  getPayments,
  getAuditLogs,
  getCronStatus,
} from '../controllers/adminController.js';
import { authenticate, authorize } from '../middleware/authMiddleware.js';
import { validate } from '../middleware/validateMiddleware.js';
import { adminUpdateUserStatusSchema } from '../validators/adminValidator.js';

const router = Router();

// Every admin endpoint strictly enforces authentication + role === 'admin' on the backend.
router.use(authenticate, authorize('admin'));

router.get('/overview', getOverview);
router.get('/users', getUsers);
router.get('/users/:id', getUser);
router.patch('/users/:id/status', validate(adminUpdateUserStatusSchema), setUserStatus);
router.get('/websites', getWebsites);
router.get('/subscriptions', getSubscriptions);
router.get('/payments', getPayments);
router.get('/audit-logs', getAuditLogs);
router.get('/cron-status', getCronStatus);

export default router;
