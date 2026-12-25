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

export const evalRouter = Router();

interface EvalSession {
  id: string;
  awb: string;
  tmsApiKey: string;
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

    const id = `eval_${crypto.randomUUID()}`;
    const state = createInitialAgentState(awb, reasonCode, language);
    evalSessions.set(id, { id, awb, tmsApiKey: tms_api_key, state });

    const opening = generateOpeningMessage(reasonCode, language, awb);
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

    if (decision.shouldWriteTms) {
      const client = new DelliveryTmsClient({ apiKey: session.tmsApiKey });
      const writer = new SafeTmsWriteService(client);
      if (decision.action === 'opt_out') {
        await writer.optOut(session.awb, false);
      } else if (decision.action === 'prepaid') {
        await writer.convertToPrepaid(session.awb, false);
      } else if (decision.action === 'rto') {
        await writer.requestRto(session.awb, 'Customer confirmed cancellation/RTO', false);
      } else if (decision.action === 'reattempt' && decision.state.extracted.slot) {
        const targetDate = addIstDays(decision.state.extracted.dayOffset ?? 1);
        await writer.bookReattempt(session.awb, targetDate, decision.state.extracted.slot, 'Customer confirmed via eval', false);
      } else if (decision.action === 'address_update' && decision.state.extracted.pincode) {
        await writer.updateAddress(
          session.awb,
          {
            line1: decision.state.extracted.line1 || 'Updated Address',
            landmark: decision.state.extracted.landmark || 'Landmark',
            city: 'Unknown',
            pincode: decision.state.extracted.pincode,
          },
          false
        );
      }
    }

    return res.status(200).json({ messages: decision.reply ? [{ text: decision.reply }] : [] });
  } catch (err) {
    return next(err);
  }
});
