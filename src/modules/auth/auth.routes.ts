import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../database/prisma';
import { env } from '../../config/env';
import { authLimiter } from '../../middleware/rateLimit';
import { requireAuth, SESSION_COOKIE_NAME } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { recordAuditEvent } from '../../services/audit.service';
import { AppError, conflict, unauthorized } from '../../utils/errors';
import { generateOpaqueToken, hashPassword, sha256, verifyPassword } from '../../utils/crypto';
import { randomBytes } from 'node:crypto';

export const authRouter = Router();


authRouter.get('/google/callback', async (req, res, next) => {
  try {
    const { code, state } = req.query;
    const savedState = req.cookies?.resq_google_state;

    res.clearCookie('resq_google_state', {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      path: '/api/v1/auth/google'
    });

    if (
      !code ||
      typeof code !== 'string' ||
      !state ||
      typeof state !== 'string' ||
      !savedState ||
      state !== savedState
    ) {
      return res.status(400).send('Invalid Google authentication state');
    }

    const tokenResponse = await fetch(
      'https://oauth2.googleapis.com/token',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({
          code,
          client_id: env.GOOGLE_CLIENT_ID,
          client_secret: env.GOOGLE_CLIENT_SECRET,
          redirect_uri: env.GOOGLE_REDIRECT_URI,
          grant_type: 'authorization_code'
        })
      }
    );

    const tokens = await tokenResponse.json();

    if (!tokenResponse.ok || !tokens.id_token) {
      return res.status(401).send('Google authentication failed');
    }

    const googleResponse = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(tokens.id_token)}`
    );

    const googleUser = await googleResponse.json();

    if (
      !googleResponse.ok ||
      googleUser.aud !== env.GOOGLE_CLIENT_ID ||
      googleUser.email_verified !== 'true' ||
      !googleUser.email ||
      !googleUser.sub ||
      !['accounts.google.com', 'https://accounts.google.com'].includes(googleUser.iss)
    ) {
      return res.status(401).send('Google account verification failed');
    }

    const email = googleUser.email.toLowerCase();

    let user = await prisma.user.findUnique({
      where: { email }
    });

    let isNewUser = false;

    if (!user) {
      user = await prisma.user.create({
        data: {
          email,
          fullName: googleUser.name || email.split('@')[0],
          passwordHash: null,
          googleSub: googleUser.sub,
          emailVerified: true
        }
      });

      isNewUser = true;
    } else {
      if (user.status !== 'ACTIVE') {
        return res.status(403).send('Your RESQ account is not active.');
      }

      if (user.googleSub && user.googleSub !== googleUser.sub) {
        return res.status(403).send('This email is linked to another Google account.');
      }

      user = await prisma.user.update({
        where: { id: user.id },
        data: {
          googleSub: googleUser.sub,
          emailVerified: true
        }
      });
    }

    await createSession(user.id, req, res);

    await recordAuditEvent({
      actorId: user.id,
      actorType: 'user',
      actionType: isNewUser ? 'AUTH_REGISTER' : 'AUTH_LOGIN',
      outcome: 'success',
      metadata: { provider: 'google' }
    });

    return res.redirect('https://aryakadu16.github.io/resQ/');

  } catch (err) {
    next(err);
  }
});

const registerSchema = z.object({
  fullName: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(120).transform((e) => e.toLowerCase()),
  password: z.string().min(8).max(128),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(120).transform((e) => e.toLowerCase()),
  password: z.string().min(1).max(128),
});

const forgotSchema = z.object({ email: z.string().trim().email().max(120).transform((e) => e.toLowerCase()) });
const resetSchema = z.object({ token: z.string().min(16), newPassword: z.string().min(8).max(128) });

async function createSession(userId: string, req: any, res: any) {
  const rawToken = generateOpaqueToken(32);
  const expiresAt = new Date(Date.now() + env.SESSION_TTL_HOURS * 60 * 60 * 1000);
  await prisma.session.create({
    data: {
      userId,
      tokenHash: sha256(rawToken),
      expiresAt,
      userAgent: req.headers['user-agent']?.slice(0, 250),
      ipAddress: req.ip,
    },
  });
  const isCrossSite = env.COOKIE_SAME_SITE === 'none';
  res.cookie(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: isCrossSite ? true : env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    expires: expiresAt,
    path: '/',
  });
  return { token: rawToken, expiresAt };
}

authRouter.post('/register', authLimiter, validate({ body: registerSchema }), async (req, res, next) => {
  try {
    const { fullName, email, password } = req.body;
    const exists = await prisma.user.findUnique({ where: { email } });
    if (exists) throw conflict('An account with this email already exists');

    const passwordHash = await hashPassword(password);
    const user = await prisma.user.create({
      data: { fullName, email, passwordHash },
      select: { id: true, email: true, fullName: true, status: true, createdAt: true },
    });
    const session = await createSession(user.id, req, res);
    await recordAuditEvent({ actorId: user.id, actorType: 'user', actionType: 'AUTH_REGISTER', outcome: 'success' });
    res.status(201).json({ user, session: { expiresAt: session.expiresAt } });
  } catch (err) { next(err); }
});

authRouter.post('/login', authLimiter, validate({ body: loginSchema }), async (req, res, next) => {
  try {
    const { email, password } = req.body;
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !user.passwordHash || !(await verifyPassword(password, user.passwordHash))) {
      await recordAuditEvent({ actorType: 'user', actionType: 'AUTH_LOGIN_FAILED', outcome: 'denied', metadata: { email } });
      throw unauthorized('Invalid email or password');
    }
    if (user.status !== 'ACTIVE') throw unauthorized('Account is not active');

    const session = await createSession(user.id, req, res);
    await recordAuditEvent({ actorId: user.id, actorType: 'user', actionType: 'AUTH_LOGIN', outcome: 'success' });
    res.json({
      user: { id: user.id, email: user.email, fullName: user.fullName, status: user.status },
      session: { expiresAt: session.expiresAt },
    });
  } catch (err) { next(err); }
});

authRouter.post('/logout', requireAuth, async (req, res, next) => {
  try {
    await prisma.session.update({ where: { id: req.auth!.sessionId }, data: { revokedAt: new Date() } });
    const isCrossSite = env.COOKIE_SAME_SITE === 'none';
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      secure: isCrossSite ? true : env.COOKIE_SECURE,
      sameSite: env.COOKIE_SAME_SITE,
      path: '/',
    });
    await recordAuditEvent({ actorId: req.auth!.userId, actorType: 'user', actionType: 'AUTH_LOGOUT', outcome: 'success' });
    res.json({ message: 'Signed out successfully' });
  } catch (err) { next(err); }
});

authRouter.get('/me', requireAuth, async (req, res, next) => {
  try {
    const memberships = await prisma.businessMembership.findMany({
      where: { userId: req.auth!.userId, status: 'ACTIVE' },
      include: { business: { select: { id: true, name: true, slug: true, onboardingStatus: true } } },
    });
    res.json({ user: req.auth, memberships });
  } catch (err) { next(err); }
});

authRouter.get('/google', (_req, res, next) => {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.GOOGLE_REDIRECT_URI) {
    return next(new AppError(
      501,
      'OAUTH_NOT_CONFIGURED',
      'Google OAuth credentials are not configured.'
    ));
  }

  const state = randomBytes(32).toString('hex');

  res.cookie('resq_google_state', state, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    maxAge: 10 * 60 * 1000,
    path: '/api/v1/auth/google'
  });

  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: env.GOOGLE_REDIRECT_URI,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    prompt: 'select_account'
  });

  return res.redirect(
    `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`
  );
});

authRouter.post('/forgot-password', authLimiter, validate({ body: forgotSchema }), async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({ where: { email: req.body.email } });
    if (user) {
      const token = generateOpaqueToken(32);
      await prisma.passwordResetToken.create({
        data: { userId: user.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3600000) },
      });
    }
    res.json({ message: 'If an account exists for that email, a password reset link has been queued.' });
  } catch (err) { next(err); }
});

authRouter.post('/reset-password', authLimiter, validate({ body: resetSchema }), async (req, res, next) => {
  try {
    const record = await prisma.passwordResetToken.findUnique({ where: { tokenHash: sha256(req.body.token) } });
    if (!record || record.usedAt || record.expiresAt < new Date()) throw unauthorized('Invalid or expired reset token');
    const passwordHash = await hashPassword(req.body.newPassword);
    await prisma.$transaction([
      prisma.user.update({ where: { id: record.userId }, data: { passwordHash } }),
      prisma.passwordResetToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
      prisma.session.updateMany({ where: { userId: record.userId, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
    await recordAuditEvent({ actorId: record.userId, actorType: 'user', actionType: 'AUTH_PASSWORD_RESET', outcome: 'success' });
    res.json({ message: 'Password updated successfully' });
  } catch (err) { next(err); }
});
