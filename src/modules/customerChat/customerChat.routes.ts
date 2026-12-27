import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../database/prisma';
import { requireAuth } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { DelliveryTmsClient } from '../../services/dellivery.client';
import { SafeTmsWriteService } from '../../services/tmsWrite.service';
import {
  createInitialAgentState,
  generateOpeningMessage,
  processCustomerTurn,
  type AgentState,
} from '../../services/conversationAgent.service';
import { env } from '../../config/env';

export const customerChatPublicRouter = Router();
export const customerChatCompanyRouter = Router();

const sendMsgSchema = z.object({
  text: z.string().trim().min(1).max(1000),
});

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function generateRawToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

function addIstDays(days: number): string {
  const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  istNow.setUTCDate(istNow.getUTCDate() + days);
  return istNow.toISOString().slice(0, 10);
}

// --- Company route: generate/rotate secure customer chat link ---
customerChatCompanyRouter.post('/:id/customer-link', requireAuth, async (req, res, next) => {
  try {
    const businessId = req.tenant?.businessId;
    if (!businessId) {
      return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Business context required' } });
    }
    const conversationId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

    const conv = await prisma.conversation.findFirst({
      where: { id: conversationId, businessId },
      include: { shipment: true },
    });
    if (!conv || !conv.shipment) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Conversation or shipment not found' } });
    }

    // Revoke previous active tokens for this conversation
    await prisma.customerChatToken.updateMany({
      where: { conversationId: conv.id, businessId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    const rawToken = generateRawToken();
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000); // 72h expiry

    await prisma.customerChatToken.create({
      data: {
        businessId,
        shipmentId: conv.shipmentId,
        conversationId: conv.id,
        tokenHash,
        expiresAt,
      },
    });

    const baseUrl = (env as unknown as Record<string, string>).PUBLIC_APP_URL || 'https://aryakadu16.github.io/resQ';
    const url = `${baseUrl.replace(/\/$/, '')}/chat.html?token=${encodeURIComponent(rawToken)}`;

    return res.status(201).json({ url, expiresAt: expiresAt.toISOString() });
  } catch (err) {
    return next(err);
  }
});

// --- Helper: resolve valid token without leaking existence details ---
async function resolveToken(rawToken: string) {
  if (!rawToken || rawToken.length < 20) return { error: 'INVALID_TOKEN' as const };
  const tokenHash = hashToken(rawToken);
  const record = await prisma.customerChatToken.findUnique({ where: { tokenHash } });
  if (!record) return { error: 'INVALID_TOKEN' as const };
  if (record.revokedAt) return { error: 'REVOKED_TOKEN' as const };
  if (record.expiresAt.getTime() < Date.now()) return { error: 'EXPIRED_TOKEN' as const };
  return { record };
}

// --- Public route: fetch safe non-PII chat state ---
customerChatPublicRouter.get('/:token', async (req, res, next) => {
  try {
    const rawToken = Array.isArray(req.params.token) ? req.params.token[0] : req.params.token;
    const resolved = await resolveToken(rawToken);
    if ('error' in resolved) {
      return res.status(resolved.error === 'EXPIRED_TOKEN' ? 410 : 401).json({
        error: { code: resolved.error, message: 'This recovery link is invalid or has expired.' },
      });
    }

    const { record } = resolved;
    const [shipment, messages] = await Promise.all([
      prisma.shipment.findFirst({
        where: { id: record.shipmentId, businessId: record.businessId },
        select: { awbNumber: true, status: true, paymentType: true },
      }),
      prisma.message.findMany({
        where: { conversationId: record.conversationId },
        orderBy: { createdAt: 'asc' },
        select: { id: true, senderType: true, body: true, createdAt: true },
      }),
    ]);

    if (!shipment) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Shipment unavailable' } });
    }

    await prisma.customerChatToken.update({
      where: { id: record.id },
      data: { lastUsedAt: new Date() },
    });

    const formatted =
      messages.length > 0
        ? messages.map((m) => ({
            role: m.senderType === 'CUSTOMER' ? 'customer' : 'agent',
            text: m.body,
            at: m.createdAt.toISOString(),
          }))
        : [
            {
              role: 'agent',
              text: generateOpeningMessage('default', 'en', shipment.awbNumber),
              at: new Date().toISOString(),
            },
          ];

    return res.status(200).json({
      awb: shipment.awbNumber,
      status: shipment.status,
      messages: formatted,
    });
  } catch (err) {
    return next(err);
  }
});

// --- Public route: send customer message through existing agent + pincode validation ---
customerChatPublicRouter.post('/:token/messages', validate({ body: sendMsgSchema }), async (req, res, next) => {
  try {
    const rawToken = Array.isArray(req.params.token) ? req.params.token[0] : req.params.token;
    const resolved = await resolveToken(rawToken);
    if ('error' in resolved) {
      return res.status(resolved.error === 'EXPIRED_TOKEN' ? 410 : 401).json({
        error: { code: resolved.error, message: 'This recovery link is invalid or has expired.' },
      });
    }

    const { record } = resolved;
    const text: string = req.body.text;

    const shipment = await prisma.shipment.findFirst({
      where: { id: record.shipmentId, businessId: record.businessId },
      select: { id: true, awbNumber: true, status: true },
    });
    if (!shipment) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Shipment unavailable' } });
    }

    // Persist customer message
    await prisma.message.create({
      data: {
        conversationId: record.conversationId,
        senderType: 'CUSTOMER',
        body: text,
      },
    });

    // Load agent state from conversation metadata or initialize fresh
    const conv = await prisma.conversation.findUnique({ where: { id: record.conversationId } });
    const prevState: AgentState =
      ((conv as unknown as { metadata?: Record<string, unknown> })?.metadata?.agentState as AgentState) ||
      createInitialAgentState(shipment.awbNumber, 'default', 'en');

    const decision = processCustomerTurn(prevState, text);

    // Pre-confirmation pincode serviceability check (reuses DelliveryTmsClient.validatePincode)
    if (
      decision.action === 'await_confirmation' &&
      decision.state.pendingAction === 'address_update' &&
      decision.state.extracted.pincode
    ) {
      const pin = decision.state.extracted.pincode;
      const client = new DelliveryTmsClient();
      try {
        const pinCheck = await client.validatePincode(pin);
        if (!pinCheck.serviceable) {
          const reply = `Sorry, pincode ${pin} is currently not serviceable. Please share a different address and 6-digit pincode.`;
          await prisma.message.create({
            data: { conversationId: record.conversationId, senderType: 'AI', body: reply },
          });
          return res.status(200).json({ reply, status: 'NON_SERVICEABLE' });
        }
      } catch {
        const reply = `We could not verify pincode ${pin} right now due to a temporary service issue. Please try again shortly.`;
        await prisma.message.create({
          data: { conversationId: record.conversationId, senderType: 'AI', body: reply },
        });
        return res.status(200).json({ reply, status: 'SERVICEABILITY_UNAVAILABLE' });
      }
    }

    // Execute confirmed TMS write-back using existing SafeTmsWriteService (idempotent + timeline)
    if (decision.shouldWriteTms) {
      const writer = new SafeTmsWriteService(new DelliveryTmsClient());
      try {
        if (decision.action === 'reattempt' && decision.state.extracted.slot) {
          const targetDate = addIstDays(decision.state.extracted.dayOffset ?? 1);
          await writer.bookReattempt(
            shipment.awbNumber,
            targetDate,
            decision.state.extracted.slot,
            'Customer confirmed via web chat',
            true
          );
        } else if (decision.action === 'address_update' && decision.state.extracted.pincode) {
          await writer.updateAddress(
            shipment.awbNumber,
            {
              line1: decision.state.extracted.line1 || 'Updated via customer chat',
              landmark: decision.state.extracted.landmark || '',
              city: '',
              pincode: decision.state.extracted.pincode,
            },
            true
          );
        } else if (decision.action === 'prepaid') {
          await writer.convertToPrepaid(shipment.awbNumber, true);
        } else if (decision.action === 'rto') {
          await writer.requestRto(shipment.awbNumber, 'Customer confirmed cancellation/RTO via web chat', true);
        }
      } catch (err: any) {
        const fallbackReply = `We could not complete your request right now: ${err?.message || 'Please try again or choose another option.'}`;
        await prisma.message.create({
          data: { conversationId: record.conversationId, senderType: 'AI', body: fallbackReply },
        });
        return res.status(200).json({ reply: fallbackReply, status: 'WRITE_RETRY_REQUIRED' });
      }
    }

    // Persist agent reply
    await prisma.message.create({
      data: {
        conversationId: record.conversationId,
        senderType: 'AI',
        body: decision.reply,
      },
    });

    return res.status(200).json({
      reply: decision.reply,
      action: decision.action,
      status: decision.state.stage,
      optedOut: decision.state.optedOut,
    });
  } catch (err) {
    return next(err);
  }
});