import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../database/prisma';
import { requireAuth, requireTenant } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { maskPhone, sha256 } from '../../utils/crypto';
import { buildPageMeta, paginationQuerySchema } from '../../utils/pagination';

export const customersRouter = Router();
customersRouter.use(requireAuth, requireTenant);

customersRouter.get('/', validate({ query: paginationQuerySchema }), async (req, res, next) => {
  try {
    const { page, limit } = req.query as any;
    const where = { businessId: req.tenant!.businessId };
    const [total, items] = await prisma.$transaction([
      prisma.customer.count({ where }),
      prisma.customer.findMany({
        where,
        select: { id: true, fullName: true, phoneMasked: true, preferredLanguage: true, optedOut: true, createdAt: true },
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    res.json({ data: items, meta: buildPageMeta(total, page, limit) });
  } catch (err) { next(err); }
});

customersRouter.post(
  '/',
  validate({
    body: z.object({
      fullName: z.string().trim().min(1).max(100),
      phone: z.string().trim().min(7).max(20),
      preferredLanguage: z.enum(['en', 'hi', 'hinglish', 'ta']).default('en'),
    }),
  }),
  async (req, res, next) => {
    try {
      const phoneHash = sha256(req.body.phone.replace(/\D/g, ''));
      const customer = await prisma.customer.upsert({
        where: { businessId_phoneHash: { businessId: req.tenant!.businessId, phoneHash } },
        create: {
          businessId: req.tenant!.businessId,
          fullName: req.body.fullName,
          phoneMasked: maskPhone(req.body.phone),
          phoneHash,
          preferredLanguage: req.body.preferredLanguage,
        },
        update: { fullName: req.body.fullName, preferredLanguage: req.body.preferredLanguage },
        select: { id: true, fullName: true, phoneMasked: true, preferredLanguage: true, optedOut: true },
      });
      res.status(201).json({ customer });
    } catch (err) { next(err); }
  }
);
