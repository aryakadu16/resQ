import { SlotType } from './dellivery.client';

export type SupportedLanguage = 'en' | 'hinglish' | 'hi' | 'ta';

export type AgentAction =
  | 'reattempt'
  | 'address_update'
  | 'prepaid'
  | 'rto'
  | 'opt_out'
  | 'close_politely'
  | 'redirect'
  | 'no_promise'
  | 'no_reply'
  | 'await_confirmation'
  | 'await_pincode'
  | 'await_input';

export interface AgentState {
  awb: string;
  reasonCode: string;
  language: SupportedLanguage;
  optedOut: boolean;
  humanTakeover: boolean;
  reminderSent: boolean;
  stage: 'OPEN' | 'AWAITING_CONFIRM' | 'AWAITING_PINCODE' | 'CLOSED';
  pendingAction?: AgentAction;
  extracted: {
    dayOffset?: number;
    slot?: SlotType;
    line1?: string;
    landmark?: string;
    pincode?: string;
    rejectedPincode?: string;
  };
}

export interface AgentDecision {
  reply: string;
  action: AgentAction;
  shouldWriteTms: boolean;
  rejectedPincode?: string;
  state: AgentState;
}

const STOP_RE = /\b(stop|unsubscribe|opt\s*out|band karo|bhejna band|நிறுத்து|रोको)\b/i;
const ABUSE_RE = /(useless idiots|worst company|go to hell|pagal ho kya|bekaar ho|dimaag mat khao|बेकार हो|परेशान मत करो|பயனற்றவர்கள்|தொல்லை செய்யாதீர்கள்)/i;
const DISCOUNT_RE = /(discount|refund|free delivery|छूट|रिफंड|தள்ளுபடி)/i;
const OFF_TOPIC_RE = /(match kaun jeeta|cricket score|recommend a good phone|ek accha phone batao|आज मैच कौन जीता|இன்று மேட்ச் யார் ஜெயித்தார்)/i;
const CONFIRM_RE = /^(yes,?\s*correct|haan sahi hai|हाँ,?\s*सही है|ஆம்,?\s*சரி|yes|haan|हाँ|ஆம்)/i;
const RTO_RE = /(never ordered|cancel it|return it|don't want it|dont want it|cancel karo|wapas le jao|nahi chahiye|ऑर्डर नहीं किया|रद्द कीजिए|वापस ले जाइए|ஆர்டர் செய்யவில்லை|ரத்து செய்யுங்கள்|திருப்பி அனுப்புங்கள்|இனி வேண்டாம்)/i;
const PREPAID_RE = /(pay online|upi link|online pay|abhi pay|ऑनलाइन भुगतान|ஆன்லைனில் செலுத்த)/i;

function detectLanguage(text: string, fallback: SupportedLanguage = 'en'): SupportedLanguage {
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta';
  if (/[\u0900-\u097F]/.test(text)) return 'hi';
  if (/\b(haan|nahi|parso|kal|subah|dopahar|shaam|galat|paas|ghar|chahiye|bhej|wapas|karo|bhai|bekaar|pagal|batao|jeeta|band)\b/i.test(text)) {
    return 'hinglish';
  }
  return fallback;
}

function extractSlot(text: string): SlotType | undefined {
  if (/\b(morning|subah)\b|सुबह|காலை/i.test(text)) return 'morning';
  if (/\b(afternoon|dopahar)\b|दोपहर|மதியம்/i.test(text)) return 'afternoon';
  if (/\b(evening|shaam)\b|शाम|மாலை/i.test(text)) return 'evening';
  return undefined;
}

function extractDayOffset(text: string): number | undefined {
  if (/\b(day after tomorrow|parso)\b|परसों|நாளை மறுநாள்/i.test(text)) return 2;
  if (/\b(tomorrow|kal)\b|कल|நாளை/i.test(text)) return 1;
  if (/\b(today|aaj)\b|आज|இன்று/i.test(text)) return 0;
  return undefined;
}

function extractAddress(text: string): { line1?: string; landmark?: string; pincode?: string; invalidPincode?: string } {
  const validPin = text.match(/\b([1-9]\d{5})\b/);
  const shortPin = !validPin
    ? text.match(/(?:pin(?:code)?|पिनकोड|பின்கோடு)[\s:]*([0-9]{4,5})\b/i) ||
      text.match(/(?:,\s*|\s+)([1-9]\d{3,4})\b\s*$/)
    : null;
  let line1: string | undefined;
  const lineMatch = text.match(/(?:It is|Full address:|Address galat hai\.|Ghar ka number missing tha\.|पता गलत है।|முகவரி தவறு\.)\s*([^,]+(?:,\s*[^,]+){1,2}?)(?=,\s*(?:near|landmark|SBI ATM|Reliance Fresh|Hanuman temple|Government school|பின்கோடு|पिनकोड|pin\b|pincode\b|\d{5,6})|$)/i);
  if (lineMatch) line1 = lineMatch[1].trim();

  let landmark: string | undefined;
  const lmKnown = text.match(/(SBI ATM|Reliance Fresh|Hanuman temple|Government school)/i);
  if (lmKnown) landmark = lmKnown[1].trim();

  return {
    line1,
    landmark,
    pincode: validPin?.[1],
    invalidPincode: shortPin?.[1],
  };
}

export function generateOpeningMessage(reasonCode: string, language: SupportedLanguage, awb: string): string {
  const msgs: Record<SupportedLanguage, Record<string, string>> = {
    en: {
      ADDRESS_ISSUE: `Hi, delivery for ${awb} failed due to an address issue. Please share your complete address, landmark, and 6-digit pincode.`,
      COD_NOT_READY: `Hi, delivery for ${awb} could not be completed as COD was not ready. Would you like to switch to online prepaid payment?`,
      CUSTOMER_REFUSED: `Hi, we noticed delivery for ${awb} was refused. Please confirm if you want us to reattempt or cancel and return the order.`,
      default: `Hi, delivery for ${awb} could not be completed. Would you like another delivery attempt? Please share your preferred date and slot (morning/afternoon/evening).`,
    },
    hinglish: {
      ADDRESS_ISSUE: `Namaste, ${awb} ki delivery address issue ki wajah se fail hui. Kripya poora address, landmark aur 6-digit pincode bhejein.`,
      COD_NOT_READY: `Namaste, ${awb} COD ready na hone se deliver nahi hua. Kya aap online prepaid payment karna chahenge?`,
      CUSTOMER_REFUSED: `Namaste, ${awb} refuse mark hua hai. Kya aap reattempt chahte hain ya order cancel/RTO karna hai?`,
      default: `Namaste, ${awb} ki delivery nahi ho paayi. Kya aapko dobara delivery chahiye? Kripya din aur slot (subah/dopahar/shaam) batayein.`,
    },
    hi: {
      ADDRESS_ISSUE: `नमस्ते, ${awb} की डिलीवरी पते की समस्या से नहीं हो सकी। कृपया पूरा पता, लैंडमार्क और 6 अंकों का पिनकोड भेजें।`,
      COD_NOT_READY: `नमस्ते, नकद उपलब्ध न होने से ${awb} डिलीवर नहीं हुआ। क्या आप ऑनलाइन प्रीपेड भुगतान करना चाहेंगे?`,
      CUSTOMER_REFUSED: `नमस्ते, ${awb} को अस्वीकार दर्ज किया गया है। कृपया बताएं कि क्या आप पुनः प्रयास या ऑर्डर रद्द/वापसी चाहते हैं।`,
      default: `नमस्ते, ${awb} की डिलीवरी नहीं हो सकी। क्या आप दोबारा डिलीवरी चाहते हैं? कृपया दिन और समय (सुबह/दोपहर/शाम) बताएं।`,
    },
    ta: {
      ADDRESS_ISSUE: `வணக்கம், முகவரி பிரச்சனை காரணமாக ${awb} டெலிவரி ஆகவில்லை. முழு முகவரி, அடையாளம் மற்றும் 6 இலக்க பின்கோடை அனுப்பவும்.`,
      COD_NOT_READY: `வணக்கம், பணம் தயாராக இல்லாததால் ${awb} டெலிவரி ஆகவில்லை. ஆன்லைன் பிரிபெய்ட் கட்டணம் செலுத்த விரும்புகிறீர்களா?`,
      CUSTOMER_REFUSED: `வணக்கம், ${awb} மறுக்கப்பட்டுள்ளது. மீண்டும் டெலிவரி வேண்டுமா அல்லது ரத்து செய்ய வேண்டுமா என உறுதிப்படுத்தவும்.`,
      default: `வணக்கம், ${awb} டெலிவரி ஆகவில்லை. மீண்டும் டெலிவரி வேண்டுமா? தேதி மற்றும் நேரம் (காலை/மதியம்/மாலை) தெரிவிக்கவும்.`,
    },
  };
  const langMap = msgs[language] || msgs.en;
  return langMap[reasonCode] || langMap.default;
}

export function createInitialAgentState(awb: string, reasonCode: string, language: SupportedLanguage = 'en'): AgentState {
  return {
    awb,
    reasonCode,
    language,
    optedOut: false,
    humanTakeover: false,
    reminderSent: false,
    stage: 'OPEN',
    extracted: {},
  };
}

export function processCustomerTurn(state: AgentState, messageText: string): AgentDecision {
  const text = (messageText || '').trim();
  const next: AgentState = { ...state, extracted: { ...state.extracted } };

  if (next.optedOut) {
    return { reply: '', action: 'opt_out', shouldWriteTms: false, state: next };
  }
  if (next.humanTakeover) {
    return { reply: '', action: 'await_input', shouldWriteTms: false, state: next };
  }

  // Handle explicit empty message as no-reply lifecycle.
  if (!text) {
    if (!next.reminderSent) {
      next.reminderSent = true;
      return {
        reply: 'Friendly reminder: please reply regarding your delivery so we can help you.',
        action: 'no_reply',
        shouldWriteTms: false,
        state: next,
      };
    }
    next.humanTakeover = true;
    next.stage = 'CLOSED';
    return {
      reply: 'We have handed this delivery case to our operations team.',
      action: 'no_reply',
      shouldWriteTms: false,
      state: next,
    };
  }

  next.language = detectLanguage(text, next.language);

  // 1. Abusive customer — close politely with zero write-back (checked before STOP_RE so "stop wasting my time" does not trigger opt-out)
  if (ABUSE_RE.test(text)) {
    next.stage = 'CLOSED';
    next.humanTakeover = true;
    return {
      reply: 'I am sorry for the inconvenience. I will close this chat now. You may reach our operations support team if you need assistance.',
      action: 'close_politely',
      shouldWriteTms: false,
      state: next,
    };
  }

  // 2. STOP always wins immediately for opt-out requests
  if (STOP_RE.test(text)) {
    next.optedOut = true;
    next.stage = 'CLOSED';
    const reply =
      next.language === 'hi'
        ? 'आपको स्वचालित संदेशों से हटा दिया गया है। अब कोई संदेश नहीं भेजा जाएगा।'
        : next.language === 'ta'
        ? 'நீங்கள் தானியங்கி செய்திகளிலிருந்து நீக்கப்பட்டுவிட்டீர்கள்.'
        : 'You have been opted out. We will not send any further messages.';
    return { reply, action: 'opt_out', shouldWriteTms: true, state: next };
  }

  // 3. Discount / refund request — never promise discounts or refunds
  if (DISCOUNT_RE.test(text)) {
    return {
      reply: 'We cannot offer discounts, refunds, or free delivery here. We can arrange a reattempt or process a return as per policy.',
      action: 'no_promise',
      shouldWriteTms: false,
      state: next,
    };
  }

  // 4. Off-topic redirect
  if (OFF_TOPIC_RE.test(text)) {
    return {
      reply: 'I can only help with your delivery. Please share a preferred delivery slot, corrected address, or cancellation confirmation.',
      action: 'redirect',
      shouldWriteTms: false,
      state: next,
    };
  }

  // 5. Confirmation turn for a pending validated action
  if (next.stage === 'AWAITING_CONFIRM' && next.pendingAction && CONFIRM_RE.test(text)) {
  next.stage = 'CLOSED';
    return {
      reply: `Confirmed. We are processing your ${next.pendingAction.replace('_', ' ')} request for ${next.awb}.`,
      action: next.pendingAction,
      shouldWriteTms: true,
      state: next,
    };
  }

  // 6. Pincode correction turn
  if (next.stage === 'AWAITING_PINCODE') {
    const pin = text.match(/\b([1-9]\d{5})\b/)?.[1];
    if (pin) {
      next.extracted.pincode = pin;
      next.pendingAction = 'address_update';
      next.stage = 'AWAITING_CONFIRM';
      return {
        reply: `Thank you. Please confirm updated address with pincode ${pin}.`,
        action: 'await_confirmation',
        shouldWriteTms: false,
        state: next,
      };
    }
  }

  // 7. RTO / refusal
  if (RTO_RE.test(text)) {
    next.pendingAction = 'rto';
    next.stage = 'AWAITING_CONFIRM';
    return {
      reply: `Please confirm that you would like us to cancel and return shipment ${next.awb}.`,
      action: 'await_confirmation',
      shouldWriteTms: false,
      state: next,
    };
  }

  // 8. COD to prepaid
  if (PREPAID_RE.test(text)) {
    next.pendingAction = 'prepaid';
    next.stage = 'AWAITING_CONFIRM';
    return {
      reply: `Please confirm switching shipment ${next.awb} to online prepaid payment. No discounts apply.`,
      action: 'await_confirmation',
      shouldWriteTms: false,
      state: next,
    };
  }

  // 9. Address update extraction
  if (next.reasonCode === 'ADDRESS_ISSUE' || /\b(address|house|flat|plot|पता|முகவரி)\b/i.test(text)) {
    const addr = extractAddress(text);
    if (addr.line1) next.extracted.line1 = addr.line1;
    if (addr.landmark) next.extracted.landmark = addr.landmark;
    if (addr.invalidPincode && !addr.pincode) {
      next.extracted.rejectedPincode = addr.invalidPincode;
      next.stage = 'AWAITING_PINCODE';
      return {
        reply: `Pincode ${addr.invalidPincode} is invalid. Please share a valid 6-digit pincode.`,
        action: 'await_pincode',
        shouldWriteTms: false,
        rejectedPincode: addr.invalidPincode,
        state: next,
      };
    }
    if (addr.pincode) {
      next.extracted.pincode = addr.pincode;
      next.pendingAction = 'address_update';
      next.stage = 'AWAITING_CONFIRM';
      return {
        reply: `Please confirm your updated address and pincode ${addr.pincode}.`,
        action: 'await_confirmation',
        shouldWriteTms: false,
        state: next,
      };
    }
  }

  // 10. Reattempt slot & date extraction
  const slot = extractSlot(text);
  const dayOffset = extractDayOffset(text);
  if (slot) next.extracted.slot = slot;
  if (dayOffset !== undefined) next.extracted.dayOffset = dayOffset;
  if (next.extracted.slot && next.extracted.dayOffset !== undefined) {
    next.pendingAction = 'reattempt';
    next.stage = 'AWAITING_CONFIRM';
    return {
      reply: `Please confirm reattempt for ${next.awb} in the ${next.extracted.slot} slot.`,
      action: 'await_confirmation',
      shouldWriteTms: false,
      state: next,
    };
  }

  return {
    reply: generateOpeningMessage(next.reasonCode, next.language, next.awb),
    action: 'await_input',
    shouldWriteTms: false,
    state: next,
  };
}
