import { Router } from 'express';
import { getPlans } from '../controllers/subscriptionController.js';

const router = Router();

router.get('/', getPlans);

export default router;
