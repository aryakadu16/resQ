import { Router } from 'express';
import { z } from 'zod';
import { randomBytes } from 'node:crypto';
import { prisma } from '../../database/prisma';
import { requireAuth, requireTenant } from '../../middleware/auth';
import { validate } from '../../middleware/validate';

export const supportRouter = Router();

const SUPPORT_CATEGORIES = [
  'Account and login',
  'Shipment synchronization',
  'Customer conversations',
  'Pincode and address correction',
  'Analytics and reports',
  'Technical issue',
  'Other',
] as const;

supportRouter.post(
  '/',
  requireAuth,
  requireTenant,
  validate({
    body: z.object({
      category: z.enum(SUPPORT_CATEGORIES).default('Other'),
      subject: z.string().trim().min(2).max(120),
      message: z.string().trim().min(5).max(2000),
      email: z.string().trim().email().max(120).optional().or(z.literal('')),
    }),
  }),
  async (req, res, next) => {
    try {
      const user = await prisma.user.findUnique({
        where: { id: req.auth!.userId },
        select: { fullName: true, email: true },
      });

      const ticketRef = `RESQ-${new Date().getFullYear()}-${randomBytes(3).toString('hex').toUpperCase()}`;
      const contactEmail = req.body.email ? req.body.email : (user?.email || 'unknown@local');

      const request = await prisma.supportRequest.create({
        data: {
          ticketRef,
          businessId: req.tenant!.businessId,
          userId: req.auth!.userId,
          name: user?.fullName || 'Workspace User',
          email: contactEmail,
          category: req.body.category,
          subject: req.body.subject,
          message: req.body.message,
          status: 'open',
        },
        select: {
          id: true,
          ticketRef: true,
          category: true,
          subject: true,
          status: true,
          createdAt: true,
        },
      });

      res.status(201).json({ supportRequest: request });
    } catch (err) {
      next(err);
    }
  }
);

supportRouter.get('/', requireAuth, requireTenant, async (req, res, next) => {
  try {
    const requests = await prisma.supportRequest.findMany({
      where: { businessId: req.tenant!.businessId },
      select: {
        id: true,
        ticketRef: true,
        category: true,
        subject: true,
        status: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 25,
    });
    res.json({ data: requests });
  } catch (err) {
    next(err);
  }
});