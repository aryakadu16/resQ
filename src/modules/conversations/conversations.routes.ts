import { Router } from 'express';
import { z } from 'zod';
import { ConversationStatus, MessageSenderType } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { requireAuth, requireTenant } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { notFound } from '../../utils/errors';

export const conversationsRouter = Router();
conversationsRouter.use(requireAuth, requireTenant);

conversationsRouter.get('/', async (req, res, next) => {
  try {
    const items = await prisma.conversation.findMany({
      where: { businessId: req.tenant!.businessId },
      include: {
        customer: { select: { fullName: true, phoneMasked: true } },
        shipment: { select: { awbNumber: true, orderId: true, courier: true, status: true } },
        messages: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
      orderBy: { lastMessageAt: 'desc' },
      take: 50,
    });
    res.json({ data: items });
  } catch (err) { next(err); }
});

conversationsRouter.post(
  '/:id/messages',
  validate({
    body: z.object({
      body: z.string().trim().min(1).max(2000),
      senderType: z.nativeEnum(MessageSenderType).default(MessageSenderType.OPERATOR),
      isInternalNote: z.boolean().default(false),
    }),
  }),
  async (req, res, next) => {
    try {
      const conv = await prisma.conversation.findFirst({ where: { id: String(req.params.id), businessId: req.tenant!.businessId } });
      if (!conv) throw notFound('Conversation not found');
      const [message] = await prisma.$transaction([
        prisma.message.create({
          data: {
            conversationId: conv.id,
            senderType: req.body.senderType,
            operatorId: req.body.senderType === MessageSenderType.OPERATOR ? req.auth!.userId : null,
            body: req.body.body,
            isInternalNote: req.body.isInternalNote,
          },
        }),
        prisma.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: new Date() } }),
      ]);
      res.status(201).json({ message });
    } catch (err) { next(err); }
  }
);

conversationsRouter.patch(
  '/:id/status',
  validate({ body: z.object({ status: z.nativeEnum(ConversationStatus), escalationReason: z.string().max(250).optional() }) }),
  async (req, res, next) => {
    try {
      const conv = await prisma.conversation.findFirst({ where: { id: String(req.params.id), businessId: req.tenant!.businessId } });
      if (!conv) throw notFound('Conversation not found');
      const updated = await prisma.conversation.update({
        where: { id: conv.id },
        data: {
          status: req.body.status,
          escalationReason: req.body.escalationReason,
          assignedOperatorId: req.body.status === ConversationStatus.HUMAN_TAKEOVER ? req.auth!.userId : conv.assignedOperatorId,
        },
      });
      res.json({ conversation: updated });
    } catch (err) { next(err); }
  }
);
