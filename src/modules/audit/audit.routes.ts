import { Router } from 'express';
import { UserRole } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { requireAuth, requireRoles, requireTenant } from '../../middleware/auth';

export const auditRouter = Router();
auditRouter.use(requireAuth, requireTenant, requireRoles(UserRole.BUSINESS_ADMIN, UserRole.OPERATIONS_MANAGER));

auditRouter.get('/', async (req, res, next) => {
  try {
    const data = await prisma.auditEvent.findMany({
      where: { businessId: req.tenant!.businessId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    res.json({ data });
  } catch (err) { next(err); }
});
