import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../database/prisma';
import { requireAuth } from '../../middleware/auth';
import { validate } from '../../middleware/validate';

export const usersRouter = Router();
usersRouter.use(requireAuth);

usersRouter.get('/profile', async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.auth!.userId },
      select: { id: true, email: true, fullName: true, emailVerified: true, status: true, createdAt: true },
    });
    res.json({ user });
  } catch (err) { next(err); }
});

usersRouter.patch('/profile', validate({ body: z.object({ fullName: z.string().trim().min(2).max(80) }) }), async (req, res, next) => {
  try {
    const user = await prisma.user.update({
      where: { id: req.auth!.userId },
      data: { fullName: req.body.fullName },
      select: { id: true, email: true, fullName: true, updatedAt: true },
    });
    res.json({ user });
  } catch (err) { next(err); }
});
