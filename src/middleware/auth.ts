import { NextFunction, Request, Response } from 'express';
import { UserRole } from '@prisma/client';
import { prisma } from '../database/prisma';
import { sha256 } from '../utils/crypto';
import { forbidden, unauthorized } from '../utils/errors';

export const SESSION_COOKIE_NAME = 'resq_session';

function extractToken(req: Request): string | null {
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof cookieToken === 'string' && cookieToken.length > 0) return cookieToken;
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = extractToken(req);
    if (!token) return next(unauthorized());

    const tokenHash = sha256(token);
    const session = await prisma.session.findUnique({
      where: { tokenHash },
      include: { user: { select: { id: true, email: true, fullName: true, status: true } } },
    });

    if (!session || session.revokedAt || session.expiresAt < new Date() || session.user.status !== 'ACTIVE') {
      return next(unauthorized('Invalid or expired session'));
    }

    req.auth = {
      userId: session.user.id,
      email: session.user.email,
      fullName: session.user.fullName,
      sessionId: session.id,
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function requireTenant(req: Request, _res: Response, next: NextFunction) {
  const businessId = (req.headers['x-business-id'] as string) || (req.params.businessId as string) || (req.query.businessId as string);
  if (!businessId) return next(forbidden('Active business identifier (X-Business-Id) is required'));
  if (!req.auth) return next(unauthorized());

  prisma.businessMembership
    .findUnique({ where: { businessId_userId: { businessId, userId: req.auth.userId } } })
    .then((membership) => {
      if (!membership || membership.status !== 'ACTIVE') {
        return next(forbidden('Access denied for the requested business'));
      }
      req.tenant = { businessId: membership.businessId, role: membership.role };
      next();
    })
    .catch(next);
}

export function requireRoles(...allowed: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.tenant) return next(forbidden('Business context required'));
    if (req.tenant.role === UserRole.PLATFORM_ADMIN || allowed.includes(req.tenant.role)) {
      return next();
    }
    return next(forbidden('You do not have permission to perform this action'));
  };
}
