import { Router } from 'express';
import { z } from 'zod';
import { IntegrationProvider, UserRole } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { env } from '../../config/env';
import { requireAuth, requireRoles, requireTenant } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { verifyHmacSignature } from '../../utils/crypto';
import { unauthorized } from '../../utils/errors';

export const integrationsRouter = Router();

integrationsRouter.post('/webhooks/:provider', async (req, res, next) => {
  try {
    const provider = req.params.provider.toUpperCase() as IntegrationProvider;
    const secret = provider === IntegrationProvider.WHATSAPP_META ? env.WHATSAPP_WEBHOOK_SECRET : env.TMS_WEBHOOK_SECRET;
    const signature = req.headers['x-hub-signature-256'] as string | undefined;
    const rawBody = JSON.stringify(req.body ?? {});

    if (secret && !verifyHmacSignature(rawBody, signature, secret)) {
      throw unauthorized('Invalid webhook signature');
    }

    const externalEventId = String(req.body?.eventId || req.body?.id || `${Date.now()}`);
    await prisma.webhookEvent.upsert({
      where: { provider_externalEventId: { provider, externalEventId } },
      create: { provider, externalEventId, signatureValid: Boolean(secret), payload: req.body ?? {} },
      update: {},
    });
    res.status(202).json({ accepted: true, deduplicatedKey: externalEventId });
  } catch (err) { next(err); }
});

integrationsRouter.use(requireAuth, requireTenant);

integrationsRouter.get('/', async (req, res, next) => {
  try {
    const items = await prisma.integrationConfig.findMany({ where: { businessId: req.tenant!.businessId } });
    res.json({ data: items });
  } catch (err) { next(err); }
});

integrationsRouter.post(
  '/',
  requireRoles(UserRole.BUSINESS_ADMIN),
  validate({
    body: z.object({
      provider: z.nativeEnum(IntegrationProvider),
      displayName: z.string().trim().min(2).max(80),
      accountRef: z.string().max(120).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const config = await prisma.integrationConfig.upsert({
        where: { businessId_provider: { businessId: req.tenant!.businessId, provider: req.body.provider } },
        create: { businessId: req.tenant!.businessId, ...req.body, status: 'NOT_CONFIGURED' },
        update: { displayName: req.body.displayName, accountRef: req.body.accountRef },
      });
      res.json({ integration: config });
    } catch (err) { next(err); }
  }
);
