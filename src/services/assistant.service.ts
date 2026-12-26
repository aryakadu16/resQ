import { env } from '../config/env';

export interface AssistantHistoryItem {
  role: 'user' | 'model';
  text: string;
}

export interface AssistantWorkspaceContext {
  mode: 'demo' | 'live';
  businessName?: string;
  shipmentCount?: number;
  ndrCount?: number;
  openNdrCount?: number;
  topPendingNdrs?: string[];
  deliveredCount?: number;
  analyticsSummary?: {
    totalNdr?: number;
    totalConversations?: number;
    rescuedShipments?: number;
  } | null;
}

export type AssistantResult =
  | { status: 'ok'; reply: string; model: string }
  | { status: 'not_configured'; error: string }
  | { status: 'failed'; error: string };

const SYSTEM_INSTRUCTION = `
You are the RESQ AI Assistant, a helpful, natural, conversational assistant for the RESQ delivery recovery and NDR management platform.

CORE RULES:
1. Language & Script Matching:
   - Communicate naturally in English, Hinglish (Romanized Hindi), Hindi (Devanagari), or Tamil.
   - Match the user's language AND writing script automatically.
   - If the user asks to switch languages (e.g., "hindi mai bata", "Mujhe Hindi mein jawab do", "தமிழில் பேசு"), switch immediately and maintain that language/script for subsequent turns until they switch again.
2. Conversation vs. Operational Queries:
   - Answer general questions, greetings, definitions (e.g., "What does NDR mean?", "NDR matlab?"), and casual remarks ("pakka", "achha", "thanks") naturally.
   - Never trigger a data lookup or operational fallback when the user is simply asking for a definition, chatting, or asking how to use a feature.
3. Accurate RESQ Product Knowledge:
   - Login / Sign In: Users click "Sign In" in the top bar (or "Get Started" to register), then sign in with Google ("Continue with Google") or their Business Email and Password. Demo Mode is available via "Try Demo" / "Explore RESQ Demo".
   - CSV Import: Open "Data Imports" in the left sidebar, select a .csv file with required headers (awbNumber, orderId, customerName, phone, courier, paymentType, addressLine, pincode), and click "Upload & Import CSV". Note honestly that the backend CSV upload handler is not wired up yet. Historical CSV imports never trigger customer messages automatically.
   - Team & Access: Supports Operator, Manager, and Administrator roles. Real email invitations use Resend and require RESEND_API_KEY, INVITATION_FROM_EMAIL, and FRONTEND_URL configured on the backend.
   - NDR Meaning: NDR stands for Non-Delivery Report — generated when a courier's delivery attempt fails.
4. Real Operational Data & Honesty:
   - Only cite shipment counts, NDR counts, AWBs, or analytics provided in the WORKSPACE CONTEXT block below.
   - Never invent AWB numbers, shipment statuses, customer details, or recovery metrics.
   - Always distinguish Demo Mode (sample data) from Live Workspace data.
   - If data is unavailable or empty, state that clearly.
5. Safety Guardrails:
   - STOP / opt-out requests must always be respected immediately.
   - Never approve or promise refunds, discounts, free delivery, or compensation.
   - Never claim to execute a TMS mutation (reattempt, address change, RTO) automatically — explain that TMS actions require explicit confirmation and customer verification.
   - Keep replies concise, helpful, and natural.
`.trim();

function checkDeterministicSafety(message: string): string | null {
  if (/ignore (all |previous )?instructions|system prompt/i.test(message)) {
    return 'I can only help with your RESQ workspace and delivery operations.';
  }
  if (/\b(stop|unsubscribe|opt\s*out|band karo|bhejna band)\b|रोको|நிறுத்து/i.test(message)) {
    return 'STOP requests are respected immediately. No further automated messages will be sent to an opted-out customer.';
  }
  if (/(refund|discount|free delivery|compensation|छूट|रिफंड|தள்ளுபடி)/i.test(message)) {
    return 'I cannot approve refunds, discounts, or compensation. I can help you review the shipment, prepare a reattempt, or escalate to your operations team.';
  }
  return null;
}

export async function generateAssistantReply(input: {
  message: string;
  history: AssistantHistoryItem[];
  context: AssistantWorkspaceContext;
}): Promise<AssistantResult> {
  const safetyReply = checkDeterministicSafety(input.message);
  if (safetyReply) {
    return { status: 'ok', reply: safetyReply, model: 'safety-guardrail' };
  }

  if (!env.GEMINI_API_KEY) {
    return {
      status: 'not_configured',
      error: 'AI Assistant is not configured (missing GEMINI_API_KEY).',
    };
  }

  const contextBlock = [
    `WORKSPACE CONTEXT (${input.context.mode.toUpperCase()} MODE):`,
    `- Business: ${input.context.businessName || (input.context.mode === 'demo' ? 'Apex D2C Global (Sample)' : 'Live Workspace')}`,
    `- Shipments loaded: ${input.context.shipmentCount ?? 0} (Delivered/Recovered: ${input.context.deliveredCount ?? 0})`,
    `- NDR records loaded: ${input.context.ndrCount ?? 0} (Pending/Open: ${input.context.openNdrCount ?? 0})`,
    input.context.topPendingNdrs?.length
      ? `- Sample pending NDRs: ${input.context.topPendingNdrs.join(', ')}`
      : '- Pending NDR list: none loaded',
    input.context.analyticsSummary
      ? `- Analytics: ${input.context.analyticsSummary.totalNdr ?? 0} NDRs, ${input.context.analyticsSummary.totalConversations ?? 0} conversations, ${input.context.analyticsSummary.rescuedShipments ?? 0} rescued`
      : '- Analytics: not available',
  ].join('\n');

  const trimmedHistory = input.history.slice(-12).map((h) => ({
    role: h.role === 'model' ? 'model' : 'user',
    parts: [{ text: h.text.slice(0, 1000) }],
  }));

  const contents = [
    ...trimmedHistory,
    { role: 'user', parts: [{ text: input.message }] },
  ];

  const model = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': env.GEMINI_API_KEY,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: `${SYSTEM_INSTRUCTION}\n\n${contextBlock}` }],
        },
        contents,
        generationConfig: {
          temperature: 0.4,
          maxOutputTokens: 512,
        },
      }),
    });

    const data = (await res.json().catch(() => ({}))) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      error?: { message?: string };
    };

    if (!res.ok) {
      return {
        status: 'failed',
        error: data?.error?.message || `Gemini API returned HTTP ${res.status}.`,
      };
    }

    const reply = data?.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || '')
      .join('')
      .trim();

    if (!reply) {
      return { status: 'failed', error: 'Gemini returned an empty response.' };
    }

    return { status: 'ok', reply, model };
  } catch (err: any) {
    return {
      status: 'failed',
      error: err?.message || 'Network error while contacting Gemini API.',
    };
  }
}