import crypto from 'crypto';
import { Router, Request, Response, NextFunction } from 'express';
import { UserRole } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../database/prisma';
import { env } from '../../config/env';
import { sha256 } from '../../utils/crypto';
import { requireAuth, requireTenant, requireRoles } from '../../middleware/auth';
import { sendInvitationEmail } from '../../services/email.service';

const ROLE_MAP = {
  Operator: UserRole.OPERATIONS_STAFF,
  Manager: UserRole.OPERATIONS_MANAGER,
  Administrator: UserRole.BUSINESS_ADMIN,
} as const;

const inviteSchema = z.object({
  email: z.string().trim().email().max(120),
  role: z.enum(['Operator', 'Manager', 'Administrator']),
});

const acceptSchema = z.object({
  token: z.string().trim().min(32).max(128),
});

export const teamRouter = Router();

/**
 * POST /api/v1/team/invitations
 * Requires active session, X-Business-Id tenant context, and BUSINESS_ADMIN / PLATFORM_ADMIN role.
 */
teamRouter.post(
  '/invitations',
  requireAuth,
  requireTenant,
  requireRoles(UserRole.BUSINESS_ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = inviteSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid email or role.' } });
      }

      const businessId = req.tenant!.businessId;
      const email = parsed.data.email.toLowerCase();
      const dbRole = ROLE_MAP[parsed.data.role];

      const existing = await prisma.invitation.findFirst({
        where: {
          businessId,
          email,
          acceptedAt: null,
          expiresAt: { gt: new Date() },
        },
      });
      if (existing) {
        return res.status(409).json({
          error: { code: 'DUPLICATE_INVITATION', message: 'An active invitation already exists for this email.' },
        });
      }

      const business = await prisma.business.findUnique({ where: { id: businessId }, select: { name: true } });
      if (!business) {
        return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Business not found.' } });
      }

      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = sha256(rawToken);
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

      const invitation = await prisma.invitation.create({
        data: {
          businessId,
          email,
          role: dbRole,
          tokenHash,
          invitedById: req.auth!.userId,
          expiresAt,
        },
      });

      const acceptUrl = `${env.FRONTEND_URL.replace(/\/+$/, '')}/?invite=${encodeURIComponent(rawToken)}`;
      const emailResult = await sendInvitationEmail({
        to: email,
        businessName: business.name,
        role: parsed.data.role,
        inviterName: req.auth!.fullName || req.auth!.email,
        acceptUrl,
        expiresAt,
      });

      if (emailResult.status === 'not_configured') {
        return res.status(503).json({
          deliveryStatus: 'not_configured',
          emailSent: false,
          invitationId: invitation.id,
          error: { code: 'EMAIL_NOT_CONFIGURED', message: emailResult.error },
        });
      }

      if (emailResult.status === 'failed') {
        return res.status(502).json({
          deliveryStatus: 'failed',
          emailSent: false,
          invitationId: invitation.id,
          error: { code: 'EMAIL_SEND_FAILED', message: emailResult.error },
        });
      }

      return res.status(201).json({
        deliveryStatus: 'sent',
        emailSent: true,
        invitation: {
          id: invitation.id,
          email: invitation.email,
          role: parsed.data.role,
          expiresAt: invitation.expiresAt,
        },
      });
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * POST /api/v1/team/invitations/accept
 * Accepts a valid, unexpired invitation token for the signed-in user.
 */
teamRouter.post(
  '/invitations/accept',
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = acceptSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid invitation token.' } });
      }

      const tokenHash = sha256(parsed.data.token);
      const invitation = await prisma.invitation.findUnique({ where: { tokenHash } });
      if (!invitation || invitation.acceptedAt) {
        return res.status(400).json({ error: { code: 'INVALID_TOKEN', message: 'Invitation token is invalid or already used.' } });
      }
      if (invitation.expiresAt <= new Date()) {
        return res.status(410).json({ error: { code: 'TOKEN_EXPIRED', message: 'Invitation has expired.' } });
      }

      await prisma.$transaction([
        prisma.businessMembership.upsert({
          where: { businessId_userId: { businessId: invitation.businessId, userId: req.auth!.userId } },
          update: { status: 'ACTIVE' },
          create: {
            businessId: invitation.businessId,
            userId: req.auth!.userId,
            role: invitation.role,
            status: 'ACTIVE',
          },
        }),
        prisma.invitation.update({
          where: { id: invitation.id },
          data: { acceptedAt: new Date() },
        }),
      ]);

      return res.status(200).json({
        accepted: true,
        businessId: invitation.businessId,
        role: invitation.role,
      });
    } catch (err) {
      return next(err);
    }
  }
);