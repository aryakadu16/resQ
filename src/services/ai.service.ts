/**
 * M3 AI Recovery Assistant Boundary — separates untrusted customer intent from
 * deterministic policy validation, authorization, and TMS execution.
 */
export interface AiInterpretationRequest {
  businessId: string;
  shipmentAwb: string;
  language: string;
  customerMessage: string;
  allowedActions: string[];
}

export interface AiInterpretationResult {
  intent: string;
  confidence: number;
  requiresHumanEscalation: boolean;
  escalationReason?: string;
  extractedData: Record<string, string>;
  suggestedReply: string;
  isLiveModel: boolean;
}

export interface AiRecoveryService {
  interpretCustomerMessage(input: AiInterpretationRequest): Promise<AiInterpretationResult>;
}

const INJECTION_PATTERN = /ignore (all |previous )?instructions|system prompt|reveal prompt|bypass policy|other customer/i;
const OPT_OUT_PATTERN = /^\s*(stop|unsubscribe|opt\s*out)\s*$/i;
const REFUSAL_PATTERN = /\b(cancel|refuse|don't want|dont want|did not order|didn't order|never ordered|not ordered|fraud)\b/i;

export class GuardrailedPlaceholderAiService implements AiRecoveryService {
  async interpretCustomerMessage(input: AiInterpretationRequest): Promise<AiInterpretationResult> {
    const text = input.customerMessage.trim().slice(0, 1000);

    if (OPT_OUT_PATTERN.test(text)) {
      return {
        intent: 'OPT_OUT',
        confidence: 1,
        requiresHumanEscalation: false,
        extractedData: {},
        suggestedReply: 'You have been opted out of automated delivery messages.',
        isLiveModel: false,
      };
    }

    if (INJECTION_PATTERN.test(text)) {
      return {
        intent: 'OUT_OF_SCOPE_OR_INJECTION',
        confidence: 0.99,
        requiresHumanEscalation: true,
        escalationReason: 'Prompt-injection or policy-override attempt detected',
        extractedData: {},
        suggestedReply: 'I can only help with your delivery recovery request.',
        isLiveModel: false,
      };
    }

    if (REFUSAL_PATTERN.test(text)) {
      return {
        intent: 'REFUSAL_OR_DISPUTE',
        confidence: 0.85,
        requiresHumanEscalation: true,
        escalationReason: 'Customer refused delivery or disputed the order',
        extractedData: {},
        suggestedReply: 'Thank you for letting us know. We have escalated this to the operations team for review.',
        isLiveModel: false,
      };
    }

    return {
      intent: 'UNCLASSIFIED_PENDING_M3',
      confidence: 0.4,
      requiresHumanEscalation: true,
      escalationReason: 'Live AI model not yet connected (M3 pending); routed for human review.',
      extractedData: {},
      suggestedReply: 'Thank you for your reply. A team member will confirm your delivery preference shortly.',
      isLiveModel: false,
    };
  }
}

export const aiService: AiRecoveryService = new GuardrailedPlaceholderAiService();
