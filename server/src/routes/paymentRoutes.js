import { Router } from 'express';
import {
  createOrder,
  confirmMock,
  verifyPayment,
  cancelPayment,
  listMyPayments,
  handleWebhook,
} from '../controllers/paymentController.js';
import { authenticate } from '../middleware/authMiddleware.js';
import { validate } from '../middleware/validateMiddleware.js';
import {
  createOrderSchema,
  mockConfirmPaymentSchema,
  verifyPaymentSchema,
  cancelPaymentSchema,
} from '../validators/paymentValidator.js';

const router = Router();

// Webhook MUST remain unauthenticated and uses raw body mounted in app.js before express.json().
router.post('/webhook', handleWebhook);

router.post('/create-order', authenticate, validate(createOrderSchema), createOrder);
router.post('/mock-confirm', authenticate, validate(mockConfirmPaymentSchema), confirmMock);
router.post('/verify', authenticate, validate(verifyPaymentSchema), verifyPayment);
router.post('/cancel', authenticate, validate(cancelPaymentSchema), cancelPayment);
router.get('/history', authenticate, listMyPayments);

export default router;
