import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { allowedOrigins, env } from './config/env';
import { logger } from './config/logger';
import { openApiSpec } from './config/openapi';
import { apiLimiter } from './middleware/rateLimit';
import { errorHandler } from './middleware/errorHandler';
import { authRouter } from './modules/auth/auth.routes';
import { usersRouter } from './modules/users/users.routes';
import { businessesRouter } from './modules/businesses/businesses.routes';
import { onboardingRouter } from './modules/onboarding/onboarding.routes';
import { shipmentsRouter } from './modules/shipments/shipments.routes';
import { ndrRouter } from './modules/ndr/ndr.routes';
import { customersRouter } from './modules/customers/customers.routes';
import { conversationsRouter } from './modules/conversations/conversations.routes';
import { recoveryRouter } from './modules/recovery/recovery.routes';
import { analyticsRouter } from './modules/analytics/analytics.routes';
import { integrationsRouter } from './modules/integrations/integrations.routes';
import { notificationsRouter } from './modules/notifications/notifications.routes';
import { auditRouter } from './modules/audit/audit.routes';
import { supportRouter } from './modules/support/support.routes';
import { teamRouter } from './modules/team/invitations.routes';
import { assistantRouter } from './modules/assistant/assistant.routes';
import { evalRouter } from './modules/eval/eval.routes';
import { whatsappWebhookRouter } from './modules/webhooks/whatsapp.routes';
import { customerChatPublicRouter, customerChatCompanyRouter } from './modules/customerChat/customerChat.routes';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
        return cb(new Error('Not allowed by CORS'));
      },
      credentials: true,
    })
  );
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        const url = (req as express.Request).originalUrl || '';
        if (url.startsWith(`${env.API_PREFIX}/webhooks/whatsapp`)) {
          (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
        }
      },
    })
  );
  app.use(cookieParser());
  app.use(pinoHttp({ logger }));
  app.use(apiLimiter);

  const api = express.Router();
  api.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'resq-backend', version: '1.0.0', timestamp: new Date().toISOString() });
  });
  api.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));
  api.use('/webhooks/whatsapp', whatsappWebhookRouter);
  api.use('/auth', authRouter);
  api.use('/users', usersRouter);
  api.use('/businesses', businessesRouter);
  api.use('/onboarding', onboardingRouter);
  api.use('/shipments', shipmentsRouter);
  api.use('/ndr', ndrRouter);
  api.use('/customers', customersRouter);
  api.use('/conversations', conversationsRouter);
  api.use('/conversations', customerChatCompanyRouter);
  api.use('/public/chat', customerChatPublicRouter);
  api.use('/recovery', recoveryRouter);
  api.use('/analytics', analyticsRouter);
  api.use('/integrations', integrationsRouter);
  api.use('/notifications', notificationsRouter);
  api.use('/audit', auditRouter);
  api.use('/support', supportRouter);
  api.use('/team', teamRouter);
  api.use('/assistant', assistantRouter);

  if (env.ENABLE_EVAL_ENDPOINTS) {
    app.use('/api/eval', evalRouter);
  }
  app.use(env.API_PREFIX, api);
  app.use((_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Endpoint not found' } }));
  app.use(errorHandler);

  return app;
}
