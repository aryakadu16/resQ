import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { validate } from '../../middleware/validate';
import { DelliveryTmsClient } from '../../services/dellivery.client';
import { addIstDays, SafeTmsWriteService } from '../../services/tmsWrite.service';
import {
  AgentState,
  createInitialAgentState,
  generateOpeningMessage,
  processCustomerTurn,
  SupportedLanguage,
} from '../../services/conversationAgent.service';
import { notFound } from '../../utils/errors';
import { recordShipmentTimelineEvent } from '../../services/shipmentTimeline.service';

export const evalRouter = Router();

interface EvalSession {
  id: string;
  awb: string;
  tmsApiKey: string;
  ndrCity?: string;
  state: AgentState;
}

const evalSessions = new Map<string, EvalSession>();

const startEvalSchema = z.object({
  awb: z.string().trim().min(3).max(80),
  tms_api_key: z.string().trim().min(8).max(300),
});

const messageEvalSchema = z.object({
  text: z.string().max(2000),
});

evalRouter.post('/conversations', validate({ body: startEvalSchema }), async (req, res, next) => {
  try {
    const { awb, tms_api_key } = req.body;
    const client = new DelliveryTmsClient({ apiKey: tms_api_key });
    const ndrPage = await client.getNdrFeed({ status: 'open', awb, page: 1, perPage: 10 });
    const items = ndrPage.data || ndrPage.items || ndrPage.ndrs || [];
    const ndr = items.find((x) => x.awb === awb) || items[0];

    const reasonCode = ndr?.reason_code || 'CUSTOMER_NOT_REACHABLE';
    const rawLang = ndr?.customer?.preferred_language || 'en';
    const language: SupportedLanguage = (['en', 'hinglish', 'hi', 'ta'].includes(rawLang) ? rawLang : 'en') as SupportedLanguage;
    const ndrCity = typeof ndr?.address?.city === 'string' && ndr.address.city.trim() ? ndr.address.city.trim() : undefined;

    const id = `eval_${crypto.randomUUID()}`;
    const state = createInitialAgentState(awb, reasonCode, language);
    evalSessions.set(id, { id, awb, tmsApiKey: tms_api_key, ndrCity, state });

    const opening = generateOpeningMessage(reasonCode, language, awb);

    await recordShipmentTimelineEvent({
      shipmentRef: awb,
      eventType: 'CONVERSATION_STARTED',
      actorType: 'agent',
      dedupDiscriminator: id,
      metadata: { reasonCode, language, source: 'eval' },
    });
    await recordShipmentTimelineEvent({
      shipmentRef: awb,
      eventType: 'CUSTOMER_CONTACTED',
      actorType: 'agent',
      dedupDiscriminator: `${id}:opening`,
      metadata: { channel: 'eval', language },
    });

    return res.status(200).json({ conversation_id: id, messages: [{ text: opening }] });
  } catch (err) {
    return next(err);
  }
});

evalRouter.post('/conversations/:id/messages', validate({ body: messageEvalSchema }), async (req, res, next) => {
  try {
    const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const conversationId = typeof rawId === 'string' ? rawId.trim() : '';
    if (!conversationId) throw notFound('Evaluation conversation not found');

    const session = evalSessions.get(conversationId);
    if (!session) throw notFound('Evaluation conversation not found');

    const decision = processCustomerTurn(session.state, req.body.text);
    session.state = decision.state;

    if (decision.action === 'reattempt') {
      await recordShipmentTimelineEvent({
        shipmentRef: session.awb,
        eventType: 'REATTEMPT_REQUESTED',
        actorType: 'customer',
        dedupDiscriminator: `${conversationId}:reattempt:${decision.state.extracted.dayOffset ?? 1}:${decision.state.extracted.slot ?? 'pending'}`,
        metadata: { source: 'eval', slot: decision.state.extracted.slot ?? null },
      });
    } else if (decision.action === 'address_update') {
      await recordShipmentTimelineEvent({
        shipmentRef: session.awb,
        eventType: 'ADDRESS_CORRECTION_REQUESTED',
        actorType: 'customer',
        dedupDiscriminator: `${conversationId}:address:${decision.state.extracted.pincode ?? 'pending'}`,
        metadata: { source: 'eval', hasPincode: Boolean(decision.state.extracted.pincode) },
      });
    } else if (decision.action === 'close_politely') {
      await recordShipmentTimelineEvent({
        shipmentRef: session.awb,
        eventType: 'HUMAN_TAKEOVER',
        actorType: 'agent',
        dedupDiscriminator: `${conversationId}:takeover`,
        metadata: { source: 'eval', reason: 'close_politely' },
      });
      await recordShipmentTimelineEvent({
        shipmentRef: session.awb,
        eventType: 'CONVERSATION_CLOSED',
        actorType: 'agent',
        dedupDiscriminator: `${conversationId}:closed`,
        metadata: { source: 'eval', reason: 'close_politely' },
      });
    } else if (decision.action === 'opt_out') {
      await recordShipmentTimelineEvent({
        shipmentRef: session.awb,
        eventType: 'CUSTOMER_OPTED_OUT',
        actorType: 'customer',
        dedupDiscriminator: `${conversationId}:opt_out`,
        metadata: { source: 'eval' },
      });
    }

    if (decision.shouldWriteTms) {
      const client = new DelliveryTmsClient({ apiKey: session.tmsApiKey });
      const writer = new SafeTmsWriteService(client);
      const persistToDb = true;

      if (decision.action === 'opt_out') {
        await writer.optOut(session.awb, persistToDb);
      } else if (decision.action === 'prepaid') {
        await writer.convertToPrepaid(session.awb, persistToDb);
      } else if (decision.action === 'rto') {
        await writer.requestRto(session.awb, 'Customer confirmed cancellation/RTO', persistToDb);
      } else if (decision.action === 'reattempt' && decision.state.extracted.slot) {
        const targetDate = addIstDays(decision.state.extracted.dayOffset ?? 1);
        try {
          await writer.bookReattempt(
            session.awb,
            targetDate,
            decision.state.extracted.slot,
            'Customer confirmed via eval',
            persistToDb
          );
        } catch (writeErr: any) {
          console.error('[eval] bookReattempt failed:', writeErr?.message || writeErr);
          return res.status(200).json({
            messages: [
              {
                text: `We couldn't schedule delivery for ${targetDate} (${decision.state.extracted.slot}). Deliveries are not available on Sundays—please choose another date (e.g., Monday) and preferred slot.`,
              },
            ],
          });
        }
      } else if (decision.action === 'address_update' && decision.state.extracted.pincode) {
        const pincode = decision.state.extracted.pincode;
        const pinCheck = await client.validatePincode(pincode);
        const resolvedCity = (pinCheck.city || session.ndrCity || '').trim();

        if (!pinCheck.serviceable || !resolvedCity) {
          await recordShipmentTimelineEvent({
            shipmentRef: session.awb,
            eventType: 'TMS_WRITEBACK_FAILED',
            actorType: 'system',
            dedupDiscriminator: `${conversationId}:address_invalid:${pincode}`,
            metadata: {
              source: 'eval',
              reason: !pinCheck.serviceable ? 'PINCODE_NOT_SERVICEABLE' : 'CITY_MISSING',
              pincode,
            },
          });
        } else {
          await writer.updateAddress(
            session.awb,
            {
              line1: decision.state.extracted.line1 || 'Updated Address',
              landmark: decision.state.extracted.landmark || 'Landmark',
              city: resolvedCity,
              pincode,
            },
            persistToDb
          );
        }
      }
    }

    return res.status(200).json({ messages: decision.reply ? [{ text: decision.reply }] : [] });
  } catch (err) {
    return next(err);
  }
});