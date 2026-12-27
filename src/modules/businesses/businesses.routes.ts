
import { Router } from 'express';
import { z } from 'zod';
import { createHash, randomBytes } from 'crypto';
import { UserRole } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { requireAuth, requireRoles, requireTenant, SESSION_COOKIE_NAME } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { recordAuditEvent } from '../../services/audit.service';
import { verifyPassword } from '../../utils/crypto';
import { env } from '../../config/env';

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

      await tx.onboardingRecord.create({
        data: { businessId: b.id, currentStep: 2, completedSteps: [1] },
      });

      await tx.businessMembership.create({
        data: {
          businessId: b.id,
          userId: req.auth!.userId,
          role: UserRole.BUSINESS_ADMIN,
        },
      });

      return b;
    });

    await recordAuditEvent({
      businessId: business.id,
      actorId: req.auth!.userId,
      actorType: 'user',
      actionType: 'BUSINESS_CREATE',
      outcome: 'success',
    });

    res.status(201).json({ business });
  } catch (err) {
    next(err);
  }
});

businessesRouter.get('/current', requireTenant, async (req, res, next) => {
  try {
    const business = await prisma.business.findUnique({
      where: { id: req.tenant!.businessId },
      include: { settings: true, onboardingRecord: true },
    });

    res.json({ business, role: req.tenant!.role });
  } catch (err) {
    next(err);
  }
});

businessesRouter.patch(
  '/current',
  requireTenant,
  requireRoles(UserRole.BUSINESS_ADMIN, UserRole.OPERATIONS_MANAGER),
  async (req, res, next) => {
    try {
      const optionalText = (max: number) =>
        z.string().trim().max(max).optional().transform((v) => (v === '' ? undefined : v));

      const schema = z.object({
        name: z.string().trim().min(2).max(120).optional(),
        website: z.string().url().optional(),
        contactEmail: z.string().trim().email().optional(),
        contactPhone: optionalText(24),
        address: optionalText(250),
        streetAddress: optionalText(200),
        city: optionalText(80),
        state: optionalText(80),
        pincode: optionalText(12),
        country: optionalText(80),
        businessHours: optionalText(120),
        timezone: optionalText(50),
        currency: optionalText(10),
      });

      const parsed = schema.parse(req.body);
      const data = Object.fromEntries(
        Object.entries(parsed).filter(([, v]) => v !== undefined)
      );

      if (data.streetAddress || data.city || data.state || data.pincode || data.country) {
        const existing = await prisma.business.findUnique({ where: { id: req.tenant!.businessId } });
        const parts = [
          data.streetAddress ?? existing?.streetAddress,
          data.city ?? existing?.city,
          data.state ?? existing?.state,
          data.pincode ?? existing?.pincode,
          data.country ?? existing?.country,
        ].filter(Boolean);
        if (parts.length && !data.address) {
          data.address = parts.join(', ');
        }
      }

      const business = await prisma.business.update({
        where: { id: req.tenant!.businessId },
        data,
      });

      res.json({ business });
    } catch (err) {
      next(err);
    }
  }
);

// CREATE TEAM INVITATION
businessesRouter.post(
  '/current/invitations',
  requireTenant,
  requireRoles(UserRole.BUSINESS_ADMIN, UserRole.OPERATIONS_MANAGER),
  validate({
    body: z.object({
      email: z.string().trim().email().transform((v) => v.toLowerCase()),
      role: z.enum(['OPERATIONS_MANAGER', 'OPERATIONS_STAFF']),
    }),
  }),
  async (req, res, next) => {
    try {
      const { email, role } = req.body;
      const businessId = req.tenant!.businessId;

      const existingUser = await prisma.user.findUnique({
        where: { email },
        include: { memberships: { where: { businessId } } },
      });

      if (existingUser?.memberships.length) {
        res.status(409).json({
          error: {
            code: 'ALREADY_MEMBER',
            message: 'This user is already a member of your business.',
          },
        });
        return;
      }

      const now = new Date();

      const existingInvitation = await prisma.invitation.findFirst({
        where: {
          businessId,
          email,
          acceptedAt: null,
          expiresAt: { gt: now },
        },
      });

      if (existingInvitation) {
        res.status(409).json({
          error: {
            code: 'INVITATION_EXISTS',
            message: 'A pending invitation already exists for this email.',
          },
        });
        return;
      }

      const rawToken = randomBytes(32).toString('hex');
      const tokenHash = createHash('sha256').update(rawToken).digest('hex');

      const invitation = await prisma.invitation.create({
        data: {
          businessId,
          email,
          role: role as UserRole,
          tokenHash,
          invitedById: req.auth!.userId,
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        },
        select: {
          id: true,
          email: true,
          role: true,
          expiresAt: true,
          createdAt: true,
        },
      });

      await recordAuditEvent({
        businessId,
        actorId: req.auth!.userId,
        actorType: 'user',
        actionType: 'TEAM_INVITATION_CREATE',
        outcome: 'success',
        metadata: { invitationId: invitation.id, email, role },
      });

      res.status(201).json({
        message: 'Invitation created successfully.',
        invitation,
        invitationToken: rawToken,
      });
    } catch (err) {
      next(err);
    }
  }
);

// GET PENDING TEAM INVITATIONS
businessesRouter.get(
  '/current/invitations',
  requireTenant,
  requireRoles(UserRole.BUSINESS_ADMIN, UserRole.OPERATIONS_MANAGER),
  async (req, res, next) => {
    try {
      const invitations = await prisma.invitation.findMany({
        where: {
          businessId: req.tenant!.businessId,
          acceptedAt: null,
          expiresAt: { gt: new Date() },
        },
        select: {
          id: true,
          email: true,
          role: true,
          expiresAt: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      });

      res.json({ invitations });
    } catch (err) {
      next(err);
    }
  }
);
// PERMANENT BUSINESS DELETION (Owner / BUSINESS_ADMIN only)
businessesRouter.delete(
  '/current',
  requireTenant,
  requireRoles(UserRole.BUSINESS_ADMIN),
  validate({
    body: z.object({
      confirmationText: z.literal('DELETE'),
      password: z.string().min(1).max(128).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const businessId = req.tenant!.businessId;

      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user) {
        res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'User not found.' } });
        return;
      }

      if (user.passwordHash) {
        if (!req.body.password || !(await verifyPassword(req.body.password, user.passwordHash))) {
          res.status(401).json({
            error: { code: 'INVALID_PASSWORD', message: 'Incorrect password. Account deletion cancelled.' },
          });
          return;
        }
      }

      await prisma.$transaction(async (tx) => {
        await tx.customerChatToken.deleteMany({ where: { businessId } });
        await tx.shipmentTimelineEvent.deleteMany({ where: { businessId } });
        await tx.business.delete({ where: { id: businessId } });
        await tx.session.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      });

      const isCrossSite = env.COOKIE_SAME_SITE === 'none';
      res.clearCookie(SESSION_COOKIE_NAME, {
        httpOnly: true,
        secure: isCrossSite ? true : env.COOKIE_SECURE,
        sameSite: env.COOKIE_SAME_SITE,
        path: '/',
      });

      res.json({ message: 'Workspace deleted permanently and active sessions revoked.' });
    } catch (err) {
      next(err);
    }
  }
);