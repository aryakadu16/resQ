import { Router, Request, Response } from 'express';
import { IntegrationProvider, MessageDeliveryStatus, MessageSenderType } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { sha256, verifyHmacSignature } from '../../utils/crypto';

export const whatsappWebhookRouter = Router();

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

const META_STATUS_MAP: Record<string, MessageDeliveryStatus> = {
  sent: MessageDeliveryStatus.SENT,
  delivered: MessageDeliveryStatus.DELIVERED,
  read: MessageDeliveryStatus.READ,
  failed: MessageDeliveryStatus.FAILED,
};

/**
 * GET /api/v1/webhooks/whatsapp
 * Meta webhook verification handshake.
 */
whatsappWebhookRouter.get('/', (req: Request, res: Response) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (
    env.WHATSAPP_WEBHOOK_VERIFY_TOKEN &&
    mode === 'subscribe' &&
    token === env.WHATSAPP_WEBHOOK_VERIFY_TOKEN &&
    typeof challenge === 'string'
  ) {
    return res.status(200).type('text/plain').send(challenge);
  }

  return res.sendStatus(403);
});

/**
 * POST /api/v1/webhooks/whatsapp
 * Receives inbound WhatsApp messages and delivery status updates from Meta.
 */
whatsappWebhookRouter.post('/', async (req: RawBodyRequest, res: Response) => {
  const signature = req.header('X-Hub-Signature-256');
  const rawBody = req.rawBody;

  if (!rawBody || !verifyHmacSignature(rawBody.toString('utf8'), signature, env.WHATSAPP_WEBHOOK_SECRET)) {
    logger.warn({ hasRawBody: Boolean(rawBody), hasSignature: Boolean(signature) }, 'Invalid WhatsApp webhook signature');
    return res.status(401).json({ error: { code: 'INVALID_SIGNATURE', message: 'Invalid webhook signature' } });
  }

  const payload = req.body ?? {};

  // Build a deterministic dedup key for the webhook delivery
  const entries = Array.isArray(payload.entry) ? payload.entry : [];
  const firstEventId =
    entries[0]?.changes?.[0]?.value?.messages?.[0]?.id ||
    entries[0]?.changes?.[0]?.value?.statuses?.[0]?.id ||
    sha256(rawBody.toString('utf8'));

  // Persist raw WebhookEvent for audit & idempotency
  let webhookEvent;
  try {
    webhookEvent = await prisma.webhookEvent.create({
      data: {
        provider: IntegrationProvider.WHATSAPP_META,
        externalEventId: firstEventId,
        signatureValid: true,
        payload,
      },
    });
  } catch (err: any) {
    if (err?.code === 'P2002') {
      // Duplicate delivery — acknowledge cleanly so Meta does not retry
      return res.sendStatus(200);
    }
    throw err;
  }

  // Acknowledge immediately after durable ingestion
  res.sendStatus(200);

  // Process asynchronously without blocking Meta's webhook timeout
  try {
    for (const entry of entries) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const change of changes) {
        const value = change?.value;
        if (!value) continue;

        const phoneNumberId: string | undefined = value?.metadata?.phone_number_id;
        let businessId: string | null = null;

        if (phoneNumberId) {
          const integration = await prisma.integrationConfig.findFirst({
            where: {
              provider: IntegrationProvider.WHATSAPP_META,
              accountRef: phoneNumberId,
            },
            select: { businessId: true },
          });
          businessId = integration?.businessId ?? null;
        }

        if (businessId && !webhookEvent.businessId) {
          await prisma.webhookEvent.update({
            where: { id: webhookEvent.id },
            data: { businessId },
          });
        }

        // 1. Handle delivery status updates
        const statuses = Array.isArray(value.statuses) ? value.statuses : [];
        for (const st of statuses) {
          const wamid: string | undefined = st?.id;
          const mappedStatus = META_STATUS_MAP[st?.status];
          if (!wamid || !mappedStatus) continue;

          const failureReason =
            st?.status === 'failed' && Array.isArray(st?.errors) && st.errors[0]
              ? `${st.errors[0].code ?? 'ERR'}: ${st.errors[0].title ?? st.errors[0].message ?? 'Delivery failed'}`
              : null;

          await prisma.message.updateMany({
            where: { externalMessageId: wamid },
            data: {
              deliveryStatus: mappedStatus,
              ...(failureReason ? { failureReason } : {}),
            },
          });
        }

        // 2. Handle inbound customer messages (requires matched tenant)
        if (!businessId) continue;

        const messages = Array.isArray(value.messages) ? value.messages : [];
        for (const msg of messages) {
          const wamid: string | undefined = msg?.id;
          const fromDigits: string | undefined = msg?.from;
          if (!wamid || !fromDigits) continue;

          const existingMsg = await prisma.message.findUnique({
            where: { externalMessageId: wamid },
            select: { id: true },
          });
          if (existingMsg) continue;

          const phoneHash = sha256(fromDigits.replace(/\D/g, ''));
          const customer = await prisma.customer.findUnique({
            where: { businessId_phoneHash: { businessId, phoneHash } },
            select: { id: true },
          });
          if (!customer) continue;

          const conversation = await prisma.conversation.findFirst({
            where: { businessId, customerId: customer.id },
            orderBy: { lastMessageAt: 'desc' },
            select: { id: true },
          });
          if (!conversation) continue;

          const bodyText =
            msg?.type === 'text'
              ? msg?.text?.body ?? ''
              : msg?.type === 'button'
              ? msg?.button?.text ?? '[button]'
              : `[${msg?.type ?? 'unsupported'} message]`;

          const now = new Date();
          await prisma.$transaction([
            prisma.message.create({
              data: {
                conversationId: conversation.id,
                senderType: MessageSenderType.CUSTOMER,
                body: bodyText,
                externalMessageId: wamid,
                deliveryStatus: MessageDeliveryStatus.DELIVERED,
              },
            }),
            prisma.conversation.update({
              where: { id: conversation.id },
              data: {
                channel: 'whatsapp',
                lastInboundAt: now,
                lastMessageAt: now,
              },
            }),
          ]);
        }
      }
    }

    await prisma.webhookEvent.update({
      where: { id: webhookEvent.id },
      data: { processedAt: new Date() },
    });
  } catch (err: any) {
    logger.error({ err: err?.message, webhookEventId: webhookEvent.id }, 'Failed to process WhatsApp webhook');
    await prisma.webhookEvent.update({
      where: { id: webhookEvent.id },
      data: { error: String(err?.message ?? 'Processing error') },
    });
  }
});