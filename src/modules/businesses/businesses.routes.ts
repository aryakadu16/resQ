import { Router } from 'express';
import { z } from 'zod';
import { UserRole } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { requireAuth, requireRoles, requireTenant } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { recordAuditEvent } from '../../services/audit.service';

export const businessesRouter = Router();
businessesRouter.use(requireAuth);

const createBusinessSchema = z.object({
  name: z.string().trim().min(2).max(120),
  website: z.string().url().optional(),
  contactEmail: z.string().email().optional(),
  contactPhone: z.string().max(24).optional(),
  industry: z.string().max(60).optional(),
  monthlyOrderVolume: z.string().max(60).optional(),
});

businessesRouter.post('/', validate({ body: createBusinessSchema }), async (req, res, next) => {
  try {
    const slug = `${req.body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${Date.now().toString(36)}`;
    const business = await prisma.$transaction(async (tx) => {
      const b = await tx.business.create({
        data: { ...req.body, slug, onboardingStatus: 'IN_PROGRESS' },
      });
      await tx.businessSettings.create({ data: { businessId: b.id } });
      await tx.onboardingRecord.create({ data: { businessId: b.id, currentStep: 2, completedSteps: [1] } });
      await tx.businessMembership.create({ data: { businessId: b.id, userId: req.auth!.userId, role: UserRole.BUSINESS_ADMIN } });
      return b;
    });
    await recordAuditEvent({ businessId: business.id, actorId: req.auth!.userId, actorType: 'user', actionType: 'BUSINESS_CREATE', outcome: 'success' });
    res.status(201).json({ business });
  } catch (err) { next(err); }
});

businessesRouter.get('/current', requireTenant, async (req, res, next) => {
  try {
    const business = await prisma.business.findUnique({
      where: { id: req.tenant!.businessId },
      include: { settings: true, onboardingRecord: true },
    });
    res.json({ business, role: req.tenant!.role });
  } catch (err) { next(err); }
});

businessesRouter.patch('/current', requireTenant, requireRoles(UserRole.BUSINESS_ADMIN, UserRole.OPERATIONS_MANAGER), async (req, res, next) => {
  try {
    const schema = z.object({
      name: z.string().trim().min(2).max(120).optional(),
      website: z.string().url().optional(),
      contactEmail: z.string().email().optional(),
      contactPhone: z.string().max(24).optional(),
      address: z.string().max(250).optional(),
      timezone: z.string().max(50).optional(),
      currency: z.string().max(10).optional(),
    });
    const data = schema.parse(req.body);
    const business = await prisma.business.update({ where: { id: req.tenant!.businessId }, data });
    res.json({ business });
  } catch (err) { next(err); }
});
