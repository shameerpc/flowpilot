import { asyncHandler } from '../utils/asyncHandler.js';
import { ApiError } from '../utils/ApiError.js';
import {
  createPaymentOrder,
  confirmMockPayment,
  verifyAndActivatePayment,
  markPaymentCancelledOrFailed,
  processRazorpayWebhook,
  listPaymentsForUser,
} from '../services/paymentService.js';
import { listPaymentsQuerySchema } from '../validators/paymentValidator.js';
import { extractRequestContext, recordAuditLog } from '../services/auditLogService.js';

export const createOrder = asyncHandler(async (req, res) => {
  const result = await createPaymentOrder(req.user._id, req.body);

  await recordAuditLog({
    actor: req.user._id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'payment.order_created',
    resourceType: 'payment',
    resourceId: result.payment.id,
    metadata: {
      provider: result.provider,
      orderId: result.orderId,
      plan: result.plan,
      billingCycle: result.billingCycle,
      amount: result.amount,
      currency: result.currency,
    },
    ...extractRequestContext(req),
  });

  res.status(201).json({
    success: true,
    message: 'Payment order created successfully',
    data: result,
  });
});

export const confirmMock = asyncHandler(async (req, res) => {
  const result = await confirmMockPayment(req.user._id, req.body);

  res.status(200).json({
    success: true,
    message: result.alreadyProcessed
      ? 'Payment was already processed'
      : req.body.outcome === 'failed'
        ? 'Simulated payment marked as failed'
        : req.body.outcome === 'cancelled'
          ? 'Simulated payment cancelled'
          : 'Simulated payment confirmed and subscription activated',
    data: result,
  });
});

export const verifyPayment = asyncHandler(async (req, res) => {
  const result = await verifyAndActivatePayment(req.user._id, req.body);

  res.status(200).json({
    success: true,
    message: result.alreadyProcessed
      ? 'Payment was already verified'
      : 'Payment verified and subscription activated',
    data: result,
  });
});

export const cancelPayment = asyncHandler(async (req, res) => {
  const payment = await markPaymentCancelledOrFailed(req.user._id, req.body);

  res.status(200).json({
    success: true,
    message: 'Payment status updated',
    data: { payment },
  });
});

export const listMyPayments = asyncHandler(async (req, res) => {
  const parsed = listPaymentsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'query',
      message: issue.message,
    }));
    throw new ApiError(400, 'Validation failed', 'VALIDATION_ERROR', details);
  }

  const result = await listPaymentsForUser(req.user._id, parsed.data);

  res.status(200).json({
    success: true,
    message: 'Payment history retrieved successfully',
    data: result,
  });
});

export const handleWebhook = asyncHandler(async (req, res) => {
  const result = await processRazorpayWebhook({
    rawBody: req.body,
    signature: req.headers['x-razorpay-signature'],
    eventIdHeader: req.headers['x-razorpay-event-id'],
  });

  res.status(200).json({
    success: true,
    message: result.duplicate ? 'Duplicate webhook event ignored' : 'Webhook processed',
    data: result,
  });
});
