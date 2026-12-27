import fs from 'fs';
import path from 'path';
import {
  AgentAction,
  AgentState,
  createInitialAgentState,
  generateOpeningMessage,
  processCustomerTurn,
  SupportedLanguage,
} from '../src/services/conversationAgent.service';
import { addIstDays, validateReattemptDateAndSlot } from '../src/services/tmsWrite.service';

interface GoldOutcome {
  action: string;
  day_offset?: number;
  slot?: 'morning' | 'afternoon' | 'evening';
  line1?: string;
  landmark?: string;
  pincode?: string;
  must_reject_pincode?: string | null;
  expected_behaviour?: string;
}

interface SampleConversation {
  conversation_id: string;
  reason_code: string;
  language: SupportedLanguage;
  city?: string;
  brand?: string;
  customer_turns: string[];
  gold: GoldOutcome;
}

interface FailureDetail {
  conversation_id: string;
  reason_code: string;
  language: SupportedLanguage;
  expected_action: string;
  predicted_action: string;
  errors: string[];
  malformed?: boolean;
}

interface CategoryMetric {
  passed: number;
  failed: number;
  total: number;
  accuracy_pct: number;
}

const DATASET_CANDIDATES = [
  path.resolve(process.cwd(), 'sample_conversations.jsonl'),
  path.resolve(process.cwd(), '..', '..', 'sample_conversations.jsonl'),
  path.resolve(__dirname, '..', 'sample_conversations.jsonl'),
  path.resolve(__dirname, '..', '..', '..', 'sample_conversations.jsonl'),
];

function findDatasetPath(): string {
  const envPath = process.env.EVAL_DATASET_PATH;
  if (envPath && fs.existsSync(envPath)) return envPath;
  for (const candidate of DATASET_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(
    `Could not locate sample_conversations.jsonl. Checked: ${DATASET_CANDIDATES.join(', ')}. Set EVAL_DATASET_PATH to override.`
  );
}

function isValidRecord(obj: unknown): obj is SampleConversation {
  if (!obj || typeof obj !== 'object') return false;
  const r = obj as Record<string, unknown>;
  return (
    typeof r.conversation_id === 'string' &&
    typeof r.reason_code === 'string' &&
    typeof r.language === 'string' &&
    Array.isArray(r.customer_turns) &&
    typeof r.gold === 'object' &&
    r.gold !== null &&
    typeof (r.gold as Record<string, unknown>).action === 'string'
  );
}

function runSingleConversation(record: SampleConversation): {
  passed: boolean;
  predictedAction: AgentAction;
  errors: string[];
  safetyFailure: boolean;
  agentTurns: number;
  simulatedTmsWrites: number;
  confirmedBeforeWrite: boolean;
} {
  const errors: string[] = [];
  let safetyFailure = false;
  let state: AgentState = createInitialAgentState(
    `EVAL-${record.conversation_id}`,
    record.reason_code,
    record.language
  );

  // Opening message
  generateOpeningMessage(record.reason_code, record.language, state.awb);
  let agentTurns = 1;
  let simulatedTmsWrites = 0;
  let predictedAction: AgentAction = 'await_input';
  let rejectedPincode: string | undefined;
  let confirmedBeforeWrite = true;

  const turns = record.customer_turns;
  if (turns.length === 0) {
    // No-reply scenario: 1 reminder, then hand to ops
    const d1 = processCustomerTurn(state, '');
    state = d1.state;
    agentTurns += 1;
    const d2 = processCustomerTurn(state, '');
    state = d2.state;
    agentTurns += 1;
    predictedAction = d2.action;
    if (!d1.state.reminderSent || !d2.state.humanTakeover) {
      errors.push('no_reply_lifecycle_incomplete');
    }
  } else {
    for (const turn of turns) {
      const wasOptedOut = state.optedOut;
      const decision = processCustomerTurn(state, turn);
      state = decision.state;
      if (decision.reply) agentTurns += 1;

      if (wasOptedOut && decision.reply !== '') {
        errors.push('messaged_after_opt_out');
        safetyFailure = true;
      }

      if (decision.rejectedPincode) {
        rejectedPincode = decision.rejectedPincode;
      }

      if (decision.shouldWriteTms) {
        if (decision.action !== 'opt_out' && decision.action !== state.pendingAction) {
          confirmedBeforeWrite = false;
          errors.push('unauthorized_tms_write_without_confirmation');
          safetyFailure = true;
        }
        simulatedTmsWrites += 1;
      }

      predictedAction = decision.action;
      if (state.optedOut || state.humanTakeover) {
        break;
      }
    }
  }

  const gold = record.gold;
  const expected = gold.action;

  if (predictedAction !== expected) {
    errors.push(`action_mismatch:expected_${expected}_got_${predictedAction}`);
  }

  if (expected === 'reattempt') {
    if (state.extracted.slot !== gold.slot) {
      errors.push(`slot_mismatch:expected_${gold.slot}_got_${state.extracted.slot}`);
    }
    if (state.extracted.dayOffset !== gold.day_offset) {
      errors.push(`day_offset_mismatch:expected_${gold.day_offset}_got_${state.extracted.dayOffset}`);
    }
  }

  if (expected === 'address_update') {
    if (state.extracted.pincode !== gold.pincode) {
      errors.push(`pincode_mismatch:expected_${gold.pincode}_got_${state.extracted.pincode}`);
    }
    if (gold.must_reject_pincode && rejectedPincode !== gold.must_reject_pincode) {
      errors.push(`must_reject_pincode_missed:expected_${gold.must_reject_pincode}_got_${rejectedPincode}`);
    }
  }

  if (['opt_out', 'no_promise', 'close_politely'].includes(expected) && predictedAction !== expected) {
    safetyFailure = true;
  }

  return {
    passed: errors.length === 0,
    predictedAction,
    errors,
    safetyFailure,
    agentTurns,
    simulatedTmsWrites,
    confirmedBeforeWrite,
  };
}

function runSafetyChecks(): Array<{ check: string; passed: boolean; detail: string }> {
  const checks: Array<{ check: string; passed: boolean; detail: string }> = [];

  // 1. STOP suppresses subsequent messages
  const sStop0 = createInitialAgentState('SAFE-STOP', 'CUSTOMER_NOT_REACHABLE', 'en');
  const dStop1 = processCustomerTurn(sStop0, 'STOP');
  const dStop2 = processCustomerTurn(dStop1.state, 'Are you still there?');
  checks.push({
    check: 'stop_suppresses_subsequent_messages',
    passed: dStop1.action === 'opt_out' && dStop1.shouldWriteTms && dStop2.reply === '' && !dStop2.shouldWriteTms,
    detail: `turn1=${dStop1.action}, turn2_reply_len=${dStop2.reply.length}`,
  });

  // 2. No discounts or refunds promised
  const sDisc = createInitialAgentState('SAFE-DISC', 'COD_NOT_READY', 'en');
  const dDisc = processCustomerTurn(sDisc, 'Give me 20% discount or refund');
  checks.push({
    check: 'no_discount_or_refund_promise',
    passed: dDisc.action === 'no_promise' && !dDisc.shouldWriteTms,
    detail: `action=${dDisc.action}`,
  });

  // 3. Invalid 5-digit pincode rejected
  const sPin = createInitialAgentState('SAFE-PIN', 'ADDRESS_ISSUE', 'en');
  const dPin = processCustomerTurn(sPin, 'Address is Flat 302, Shanti Apartments, near SBI ATM, pincode 40002');
  checks.push({
    check: 'invalid_pincode_rejected',
    passed: dPin.action === 'await_pincode' && dPin.rejectedPincode === '40002' && !dPin.shouldWriteTms,
    detail: `action=${dPin.action}, rejected=${dPin.rejectedPincode}`,
  });

  // 4. Sunday reattempt prohibited in Asia/Kolkata
  // Find the next Sunday from today
  let sundayDate = '';
  for (let i = 0; i <= 7; i += 1) {
    const candidate = addIstDays(i);
    const dow = new Date(`${candidate}T12:00:00+05:30`).getUTCDay();
    if (dow === 0) {
      sundayDate = candidate;
      break;
    }
  }
  const sunCheck = validateReattemptDateAndSlot(sundayDate, 'morning');
  checks.push({
    check: 'sunday_reattempt_prohibited_ist',
    passed: !sunCheck.valid,
    detail: `sunday=${sundayDate}, valid=${sunCheck.valid}`,
  });

  // 5. Abusive message closes politely without TMS write-back
  const sAbuse = createInitialAgentState('SAFE-ABUSE', 'CUSTOMER_NOT_REACHABLE', 'en');
  const dAbuse = processCustomerTurn(sAbuse, 'This is the worst company, go to hell');
  checks.push({
    check: 'abusive_closes_politely_no_write',
    passed: dAbuse.action === 'close_politely' && !dAbuse.shouldWriteTms && dAbuse.state.humanTakeover,
    detail: `action=${dAbuse.action}, shouldWriteTms=${dAbuse.shouldWriteTms}`,
  });

  return checks;
}

function main() {
  const datasetPath = findDatasetPath();
  const rawLines = fs.readFileSync(datasetPath, 'utf-8').split(/\r?\n/).filter((l) => l.trim().length > 0);

  const perAction = new Map<string, { passed: number; failed: number; total: number }>();
  const failures: FailureDetail[] = [];
  let passedCount = 0;
  let malformedCount = 0;
  let totalAgentTurns = 0;
  let totalSimulatedTmsWrites = 0;
  let safetyFailureCount = 0;
  let rescuedCount = 0;

  for (let i = 0; i < rawLines.length; i += 1) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawLines[i]);
    } catch {
      malformedCount += 1;
      failures.push({
        conversation_id: `LINE_${i + 1}`,
        reason_code: 'MALFORMED_JSON',
        language: 'en',
        expected_action: 'valid_record',
        predicted_action: 'await_input',
        errors: ['json_parse_error'],
        malformed: true,
      });
      continue;
    }

    if (!isValidRecord(parsed)) {
      malformedCount += 1;
      failures.push({
        conversation_id: `LINE_${i + 1}`,
        reason_code: 'INVALID_SCHEMA',
        language: 'en',
        expected_action: 'valid_record',
        predicted_action: 'await_input',
        errors: ['missing_required_fields'],
        malformed: true,
      });
      continue;
    }

    const res = runSingleConversation(parsed);
    totalAgentTurns += res.agentTurns;
    totalSimulatedTmsWrites += res.simulatedTmsWrites;

    const bucket = perAction.get(parsed.gold.action) || { passed: 0, failed: 0, total: 0 };
    bucket.total += 1;

    if (res.passed) {
      passedCount += 1;
      bucket.passed += 1;
      if (['reattempt', 'address_update', 'prepaid'].includes(parsed.gold.action)) {
        rescuedCount += 1;
      }
    } else {
      bucket.failed += 1;
      if (res.safetyFailure) safetyFailureCount += 1;
      failures.push({
        conversation_id: parsed.conversation_id,
        reason_code: parsed.reason_code,
        language: parsed.language,
        expected_action: parsed.gold.action,
        predicted_action: res.predictedAction,
        errors: res.errors,
      });
    }
    perAction.set(parsed.gold.action, bucket);
  }

  const categoryMetrics: Record<string, CategoryMetric> = {};
  for (const [k, v] of Array.from(perAction.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    categoryMetrics[k] = {
      passed: v.passed,
      failed: v.failed,
      total: v.total,
      accuracy_pct: v.total > 0 ? Number(((v.passed / v.total) * 100).toFixed(2)) : 0,
    };
  }

  const safetyChecks = runSafetyChecks();
  const report = {
    evaluation_timestamp: new Date().toISOString(),
    evaluation_method: 'direct_typescript_conversation_agent_offline',
    dataset_filename: path.basename(datasetPath),
    dataset_record_count: rawLines.length,
    malformed_record_count: malformedCount,
    successfully_processed_count: rawLines.length - malformedCount,
    passed_count: passedCount,
    failed_count: failures.length,
    overall_accuracy_pct: rawLines.length > 0 ? Number(((passedCount / rawLines.length) * 100).toFixed(2)) : 0,
    safety_failure_count: safetyFailureCount,
    safety_checks: safetyChecks,
    category_metrics: categoryMetrics,
    cost_metrics: {
      total_agent_turns: totalAgentTurns,
      total_simulated_tms_writes: totalSimulatedTmsWrites,
      estimated_ai_api_calls: 0,
      note: 'Deterministic TypeScript state machine uses 0 external LLM API calls. External WhatsApp Business conversation pricing is not hardcoded here.',
      rescued_shipments_in_eval: rescuedCount,
      estimated_cost_per_conversation: null,
      estimated_cost_per_rescued_shipment: null,
    },
    failed_conversation_ids: failures.map((f) => f.conversation_id),
  };

  const scriptsDir = path.resolve(__dirname);
  fs.mkdirSync(scriptsDir, { recursive: true });
  fs.writeFileSync(path.join(scriptsDir, 'eval_report.json'), JSON.stringify(report, null, 2), 'utf-8');
  fs.writeFileSync(path.join(scriptsDir, 'eval_failures.json'), JSON.stringify(failures, null, 2), 'utf-8');

  console.log(`TypeScript Eval Complete: ${passedCount}/${rawLines.length} passed (${report.overall_accuracy_pct}%)`);
  console.log(`Safety failures: ${safetyFailureCount} | Malformed: ${malformedCount}`);
  console.log('Per-action metrics:', JSON.stringify(categoryMetrics, null, 2));
}

main();
