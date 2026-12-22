import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../database/prisma';
import { validate } from '../../middleware/validate';

export const supportRouter = Router();

supportRouter.post(
  '/',
  validate({
    body: z.object({
      name: z.string().trim().min(2).max(80),
      email: z.string().trim().email().max(120),
      subject: z.string().trim().min(2).max(120),
      message: z.string().trim().min(5).max(2000),
    }),
  }),
  async (req, res, next) => {
    try {
      const request = await prisma.supportRequest.create({ data: req.body });
      res.status(201).json({ supportRequest: { id: request.id, status: request.status, createdAt: request.createdAt } });
    } catch (err) { next(err); }
  }
);
