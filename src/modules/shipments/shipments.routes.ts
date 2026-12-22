import { Router } from 'express';
import { z } from 'zod';
import { PaymentType, ShipmentStatus } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { requireAuth, requireTenant } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { buildPageMeta, paginationQuerySchema } from '../../utils/pagination';
import { notFound } from '../../utils/errors';

export const shipmentsRouter = Router();
shipmentsRouter.use(requireAuth, requireTenant);

const listQuerySchema = paginationQuerySchema.extend({
  search: z.string().max(100).optional(),
  status: z.nativeEnum(ShipmentStatus).optional(),
  courier: z.string().max(60).optional(),
  paymentType: z.nativeEnum(PaymentType).optional(),
});

const createShipmentSchema = z.object({
  customerId: z.string().min(1),
  awbNumber: z.string().trim().min(3).max(60),
  orderId: z.string().trim().min(1).max(60),
  courier: z.string().trim().min(2).max(60),
  paymentType: z.nativeEnum(PaymentType).default(PaymentType.COD),
  orderValue: z.number().nonnegative().optional(),
  addressLine: z.string().trim().min(3).max(300),
  pincode: z.string().trim().min(4).max(12),
});

shipmentsRouter.get('/', validate({ query: listQuerySchema }), async (req, res, next) => {
  try {
    const { page, limit, sortOrder, search, status, courier, paymentType } = req.query as any;
    const where: any = { businessId: req.tenant!.businessId };
    if (status) where.status = status;
    if (courier) where.courier = courier;
    if (paymentType) where.paymentType = paymentType;
    if (search) {
      where.OR = [
        { awbNumber: { contains: search, mode: 'insensitive' } },
        { orderId: { contains: search, mode: 'insensitive' } },
        { customer: { fullName: { contains: search, mode: 'insensitive' } } },
      ];
    }

    const [total, items] = await prisma.$transaction([
      prisma.shipment.count({ where }),
      prisma.shipment.findMany({
        where,
        include: { customer: { select: { id: true, fullName: true, phoneMasked: true, preferredLanguage: true } } },
        orderBy: { createdAt: sortOrder },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    res.json({ data: items, meta: buildPageMeta(total, page, limit) });
  } catch (err) { next(err); }
});

shipmentsRouter.post('/', validate({ body: createShipmentSchema }), async (req, res, next) => {
  try {
    const customer = await prisma.customer.findFirst({ where: { id: req.body.customerId, businessId: req.tenant!.businessId } });
    if (!customer) throw notFound('Customer not found in this business');
    const shipment = await prisma.shipment.create({
      data: { ...req.body, businessId: req.tenant!.businessId },
    });
    res.status(201).json({ shipment });
  } catch (err) { next(err); }
});

shipmentsRouter.get('/:id', async (req, res, next) => {
  try {
    const shipment = await prisma.shipment.findFirst({
      where: { id: req.params.id, businessId: req.tenant!.businessId },
      include: {
        customer: { select: { id: true, fullName: true, phoneMasked: true, preferredLanguage: true, optedOut: true } },
        events: { orderBy: { occurredAt: 'desc' } },
        ndrRecords: { orderBy: { detectedAt: 'desc' } },
        recoveryCases: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!shipment) throw notFound('Shipment not found');
    res.json({ shipment });
  } catch (err) { next(err); }
});
