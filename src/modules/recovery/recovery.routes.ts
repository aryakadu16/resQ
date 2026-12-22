import { Router } from 'express';
import { z } from 'zod';
import { RecoveryActionType, RecoveryOutcome } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { requireAuth, requireTenant } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { recordAuditEvent } from '../../services/audit.service';
import { notFound } from '../../utils/errors';

export const recoveryRouter = Router();
recoveryRouter.use(requireAuth, requireTenant);

recoveryRouter.get('/', async (req, res, next) => {
  try {
    const cases = await prisma.recoveryCase.findMany({
      where: { businessId: req.tenant!.businessId },
      include: { shipment: { select: { awbNumber: true, orderId: true, status: true } } },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    res.json({ data: cases });
  } catch (err) { next(err); }
});

recoveryRouter.post(
  '/',
  validate({
    body: z.object({
      shipmentId: z.string().min(1),
      ndrRecordId: z.string().min(1),
      idempotencyKey: z.string().trim().min(6).max(120),
      detectedIntent: z.string().max(120).optional(),
      proposedAction: z.nativeEnum(RecoveryActionType).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const existing = await prisma.recoveryCase.findUnique({ where: { idempotencyKey: req.body.idempotencyKey } });
      if (existing) {
        if (existing.businessId !== req.tenant!.businessId) throw notFound('Recovery case not found');
        return res.json({ recoveryCase: existing, deduplicated: true });
      }
      const ndr = await prisma.ndrRecord.findFirst({ where: { id: req.body.ndrRecordId, shipmentId: req.body.shipmentId, businessId: req.tenant!.businessId } });
      if (!ndr) throw notFound('NDR record not found in this business');

      const recoveryCase = await prisma.recoveryCase.create({
        data: {
          businessId: req.tenant!.businessId,
          shipmentId: req.body.shipmentId,
          ndrRecordId: req.body.ndrRecordId,
          idempotencyKey: req.body.idempotencyKey,
          detectedIntent: req.body.detectedIntent,
          proposedAction: req.body.proposedAction,
          outcome: RecoveryOutcome.PENDING,
        },
      });
      await recordAuditEvent({ businessId: req.tenant!.businessId, actorId: req.auth!.userId, actorType: 'user', actionType: 'RECOVERY_CASE_CREATE', shipmentRef: req.body.shipmentId, outcome: 'success' });
      res.status(201).json({ recoveryCase, deduplicated: false });
    } catch (err) { next(err); }
  }
);
