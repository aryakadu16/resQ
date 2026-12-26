import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../../database/prisma';
import { requireAuth, requireTenant } from '../../middleware/auth';
import {
  generateAssistantReply,
  AssistantWorkspaceContext,
} from '../../services/assistant.service';

const chatSchema = z.object({
  message: z.string().trim().min(1).max(1000),
  mode: z.enum(['demo', 'live']).default('live'),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'model']),
        text: z.string().max(1000),
      })
    )
    .max(20)
    .default([]),
  demoContext: z
    .object({
      shipmentCount: z.number().int().nonnegative().optional(),
      deliveredCount: z.number().int().nonnegative().optional(),
      ndrCount: z.number().int().nonnegative().optional(),
      openNdrCount: z.number().int().nonnegative().optional(),
      topPendingNdrs: z.array(z.string()).max(5).optional(),
    })
    .optional(),
});

export const assistantRouter = Router();

/**
 * POST /api/v1/assistant/demo-chat
 * Unauthenticated endpoint strictly for Demo Mode sample context (never touches live DB).
 */
assistantRouter.post(
  '/demo-chat',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = chatSchema.safeParse({ ...req.body, mode: 'demo' });
      if (!parsed.success) {
        return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid chat request.' } });
      }
      const context: AssistantWorkspaceContext = {
        mode: 'demo',
        businessName: 'Apex D2C Global (Sample)',
        ...(parsed.data.demoContext || {}),
      };
      const result = await generateAssistantReply({
        message: parsed.data.message,
        history: parsed.data.history,
        context,
      });
      if (result.status === 'not_configured') {
        return res.status(503).json({ error: { code: 'AI_NOT_CONFIGURED', message: result.error } });
      }
      if (result.status === 'failed') {
        return res.status(502).json({ error: { code: 'AI_PROVIDER_ERROR', message: result.error } });
      }
      return res.json({ reply: result.reply, model: result.model });
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * POST /api/v1/assistant/chat
 * Authenticated, tenant-isolated endpoint for Live Workspace queries.
 */
assistantRouter.post(
  '/chat',
  requireAuth,
  requireTenant,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = chatSchema.safeParse({ ...req.body, mode: 'live' });
      if (!parsed.success) {
        return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid chat request.' } });
      }

      const businessId = req.tenant!.businessId;
      const [business, shipmentCount, deliveredCount, ndrRecords, convCount] = await Promise.all([
        prisma.business.findUnique({ where: { id: businessId }, select: { name: true } }),
        prisma.shipment.count({ where: { businessId } }),
        prisma.shipment.count({ where: { businessId, status: { in: ['DELIVERED', 'RECOVERED'] } } }),
        prisma.ndrRecord.findMany({
          where: { businessId },
          select: { status: true, reasonCategory: true, shipment: { select: { awbNumber: true } } },
          take: 50,
        }),
        prisma.conversation.count({ where: { businessId } }),
      ]);

      const openNdrs = ndrRecords.filter((n) => !['RESOLVED', 'CLOSED'].includes(String(n.status).toUpperCase()));
      const context: AssistantWorkspaceContext = {
        mode: 'live',
        businessName: business?.name || 'Live Workspace',
        shipmentCount,
        deliveredCount,
        ndrCount: ndrRecords.length,
        openNdrCount: openNdrs.length,
        topPendingNdrs: openNdrs.slice(0, 5).map((n) => `${n.shipment?.awbNumber || 'AWB'} (${n.reasonCategory || n.status})`),
        analyticsSummary: {
          totalNdr: ndrRecords.length,
          totalConversations: convCount,
          rescuedShipments: deliveredCount,
        },
      };

      const result = await generateAssistantReply({
        message: parsed.data.message,
        history: parsed.data.history,
        context,
      });

      if (result.status === 'not_configured') {
        return res.status(503).json({ error: { code: 'AI_NOT_CONFIGURED', message: result.error } });
      }
      if (result.status === 'failed') {
        return res.status(502).json({ error: { code: 'AI_PROVIDER_ERROR', message: result.error } });
      }
      return res.json({ reply: result.reply, model: result.model });
    } catch (err) {
      return next(err);
    }
  }
);