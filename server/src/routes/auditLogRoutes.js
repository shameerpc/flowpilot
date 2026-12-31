import { Router } from 'express';
import { getMyAuditLogs } from '../controllers/auditLogController.js';
import { authenticate } from '../middleware/authMiddleware.js';

const router = Router();

router.use(authenticate);
router.get('/', getMyAuditLogs);

export default router;
