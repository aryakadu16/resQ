import { Router } from 'express';
import { z } from 'zod';
import { NdrReasonCategory, NdrStatus } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { requireAuth, requireTenant } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { buildPageMeta, paginationQuerySchema } from '../../utils/pagination';
import { notFound } from '../../utils/errors';
import { recordShipmentTimelineEvent } from '../../services/shipmentTimeline.service';

export const ndrRouter = Router();
ndrRouter.use(requireAuth, requireTenant);

ndrRouter.get(
  '/',
  validate({
    query: paginationQuerySchema.extend({
      status: z.nativeEnum(NdrStatus).optional(),
      reasonCategory: z.nativeEnum(NdrReasonCategory).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const { page, limit, sortOrder, status, reasonCategory } = req.query as any;
      const where: any = { businessId: req.tenant!.businessId };
      if (status) where.status = status;
      if (reasonCategory) where.reasonCategory = reasonCategory;
      const [total, items] = await prisma.$transaction([
        prisma.ndrRecord.count({ where }),
        prisma.ndrRecord.findMany({
          where,
          include: { shipment: { select: { awbNumber: true, orderId: true, courier: true } } },
          orderBy: { detectedAt: sortOrder },
          skip: (page - 1) * limit,
          take: limit,
        }),
      ]);
      res.json({ data: items, meta: buildPageMeta(total, page, limit) });
    } catch (err) { next(err); }
  }
);

ndrRouter.post(
  '/',
  validate({
    body: z.object({
      shipmentId: z.string().min(1),
      externalEventId: z.string().max(120).optional(),
      reasonCategory: z.nativeEnum(NdrReasonCategory).default(NdrReasonCategory.OTHER),
      rawReason: z.string().trim().min(2).max(200),
      attemptNumber: z.number().int().min(1).max(10),
    }),
  }),
  async (req, res, next) => {
    try {
      const shipment = await prisma.shipment.findFirst({ where: { id: req.body.shipmentId, businessId: req.tenant!.businessId } });
      if (!shipment) throw notFound('Shipment not found in this business');
      const eligible = !['DELIVERED', 'CANCELLED', 'RTO_CONFIRMED'].includes(shipment.status);
      const ndr = await prisma.ndrRecord.create({
        data: {
          businessId: req.tenant!.businessId,
          shipmentId: shipment.id,
          externalEventId: req.body.externalEventId,
          reasonCategory: req.body.reasonCategory,
          rawReason: req.body.rawReason,
          attemptNumber: req.body.attemptNumber,
          eligible,
          status: eligible ? NdrStatus.OPEN : NdrStatus.INELIGIBLE,
        },
      });

      await recordShipmentTimelineEvent({
        shipmentRef: shipment.awbNumber,
        businessId: req.tenant!.businessId,
        eventType: 'NDR_DETECTED',
        actorType: 'system',
        dedupDiscriminator: ndr.externalEventId || ndr.id,
        metadata: {
          ndrId: ndr.id,
          reasonCategory: ndr.reasonCategory,
          attemptNumber: ndr.attemptNumber,
          eligible: ndr.eligible,
          status: ndr.status,
          source: 'ndr_route',
        },
      });

      res.status(201).json({ ndr });
    } catch (err) { next(err); }
  }
);

ndrRouter.get('/:awb/timeline', async (req, res, next) => {
  try {
    const awb = String(req.params.awb || '').trim();
    if (!awb) {
      return res.json({ data: [] });
    }
    const events = await prisma.shipmentTimelineEvent.findMany({
      where: {
        shipmentRef: awb,
        businessId: req.tenant!.businessId,
      },
      orderBy: { occurredAt: 'asc' },
    });
    return res.json({ data: events });
  } catch (err) {
    return next(err);
  }
});