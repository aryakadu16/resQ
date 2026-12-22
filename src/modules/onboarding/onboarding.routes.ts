import { Router } from 'express';
import { z } from 'zod';
import { UserRole } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { requireAuth, requireRoles, requireTenant } from '../../middleware/auth';
import { validate } from '../../middleware/validate';

export const onboardingRouter = Router();
onboardingRouter.use(requireAuth, requireTenant);

onboardingRouter.get('/', async (req, res, next) => {
  try {
    const record = await prisma.onboardingRecord.findUnique({ where: { businessId: req.tenant!.businessId } });
    res.json({ onboarding: record });
  } catch (err) { next(err); }
});

onboardingRouter.put(
  '/',
  requireRoles(UserRole.BUSINESS_ADMIN),
  validate({
    body: z.object({
      currentStep: z.number().int().min(1).max(7),
      completedSteps: z.array(z.number().int().min(1).max(7)).max(7),
      payload: z.record(z.unknown()).default({}),
    }),
  }),
  async (req, res, next) => {
    try {
      const record = await prisma.onboardingRecord.upsert({
        where: { businessId: req.tenant!.businessId },
        create: { businessId: req.tenant!.businessId, ...req.body, status: 'IN_PROGRESS' },
        update: { ...req.body, status: 'IN_PROGRESS' },
      });
      res.json({ onboarding: record });
    } catch (err) { next(err); }
  }
);

onboardingRouter.post('/complete', requireRoles(UserRole.BUSINESS_ADMIN), async (req, res, next) => {
  try {
    const [record] = await prisma.$transaction([
      prisma.onboardingRecord.update({
        where: { businessId: req.tenant!.businessId },
        data: { status: 'COMPLETED', currentStep: 7, completedAt: new Date() },
      }),
      prisma.business.update({
        where: { id: req.tenant!.businessId },
        data: { onboardingStatus: 'COMPLETED' },
      }),
    ]);
    res.json({ onboarding: record });
  } catch (err) { next(err); }
});
