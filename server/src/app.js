import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import { env } from './config/env.js';
import authRoutes from './routes/authRoutes.js';
import auditLogRoutes from './routes/auditLogRoutes.js';
import planRoutes from './routes/planRoutes.js';
import subscriptionRoutes from './routes/subscriptionRoutes.js';
import paymentRoutes from './routes/paymentRoutes.js';
import websiteRoutes from './routes/websiteRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import { notFoundHandler, errorHandler } from './middleware/errorMiddleware.js';

const app = express();

app.disable('x-powered-by');
// Trust exactly one proxy hop (Render's load balancer) so req.ip reflects the real
// client IP for rate limiting and express-rate-limit v8 accepts X-Forwarded-For.
app.set('trust proxy', 1);
app.use(helmet());
app.use(
  cors({
    origin(origin, callback) {
      // Requests without an Origin header (health checks, curl, same-origin) are not
      // subject to browser CORS; allow them through without CORS headers.
      if (!origin || env.corsOrigins.includes(origin)) {
        return callback(null, true);
      }
      // Disallowed origins get no Access-Control-Allow-Origin header (never '*').
      return callback(null, false);
    },
    credentials: true,
  })
);
// Razorpay webhooks require the exact raw request bytes for HMAC-SHA256 verification.
app.use(
  '/api/payments/webhook',
  express.raw({ type: 'application/json', limit: '100kb' })
);
app.use(express.json({ limit: '10kb' }));
app.use(cookieParser());

app.get('/api/health', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'FlowPilot API is running',
    data: {
      status: 'ok',
      database: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
      timestamp: new Date().toISOString(),
    },
  });
});

app.use('/api/auth', authRoutes);
app.use('/api/audit-logs', auditLogRoutes);
app.use('/api/plans', planRoutes);
app.use('/api/subscriptions', subscriptionRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/websites', websiteRoutes);
app.use('/api/admin', adminRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
