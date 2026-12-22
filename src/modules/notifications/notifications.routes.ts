import { Router } from 'express';
import { prisma } from '../../database/prisma';
import { requireAuth, requireTenant } from '../../middleware/auth';

export const notificationsRouter = Router();
notificationsRouter.use(requireAuth, requireTenant);

notificationsRouter.get('/', async (req, res, next) => {
  try {
    const data = await prisma.notification.findMany({
      where: { businessId: req.tenant!.businessId },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
    res.json({ data });
  } catch (err) { next(err); }
});

notificationsRouter.patch('/:id/read', async (req, res, next) => {
  try {
    await prisma.notification.updateMany({ where: { id: req.params.id, businessId: req.tenant!.businessId }, data: { read: true } });
    res.json({ updated: true });
  } catch (err) { next(err); }
});
