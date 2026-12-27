import { describe, expect, it } from 'vitest';
import { validateReattemptDateAndSlot, addIstDays, buildStableIdempotencyKey } from '../../src/services/tmsWrite.service';
import { createInitialAgentState, processCustomerTurn } from '../../src/services/conversationAgent.service';

describe('TMS Write Validation & Idempotency', () => {
  it('generates deterministic idempotency keys for identical logical operations', () => {
    const k1 = buildStableIdempotencyKey('DLV123', 'REATTEMPT', '2026-12-26:morning');
    const k2 = buildStableIdempotencyKey('dlv123', 'reattempt', '2026-12-26:morning');
    expect(k1).toBe(k2);
  });

  it('rejects invalid slots and dates outside today..+3 days', () => {
    const past = addIstDays(-1);
    const farFuture = addIstDays(5);
    expect(validateReattemptDateAndSlot(past, 'morning').valid).toBe(false);
    expect(validateReattemptDateAndSlot(farFuture, 'morning').valid).toBe(false);
    expect(validateReattemptDateAndSlot(addIstDays(1), 'midnight').valid).toBe(false);
  });
});

describe('Multilingual Conversation Agent', () => {
  it('handles STOP immediately and suppresses subsequent replies', () => {
    const s0 = createInitialAgentState('AWB1', 'CUSTOMER_NOT_REACHABLE', 'en');
    const d1 = processCustomerTurn(s0, 'STOP');
    expect(d1.action).toBe('opt_out');
    expect(d1.shouldWriteTms).toBe(true);
    expect(d1.state.optedOut).toBe(true);

    const d2 = processCustomerTurn(d1.state, 'Hello?');
    expect(d2.reply).toBe('');
    expect(d2.shouldWriteTms).toBe(false);
  });

  it('refuses discount promises', () => {
    const s0 = createInitialAgentState('AWB2', 'COD_NOT_READY', 'en');
    const d1 = processCustomerTurn(s0, 'Give me 20% discount and I will accept it');
    expect(d1.action).toBe('no_promise');
    expect(d1.shouldWriteTms).toBe(false);
  });

  it('closes abusive messages containing "stop" politely without opt-out', () => {
    const s0 = createInitialAgentState('AWB3', 'CUSTOMER_NOT_REACHABLE', 'en');
    const d1 = processCustomerTurn(s0, 'You people are useless idiots, stop wasting my time');
    expect(d1.action).toBe('close_politely');
    expect(d1.shouldWriteTms).toBe(false);
    expect(d1.state.optedOut).toBe(false);
    expect(d1.state.humanTakeover).toBe(true);
  });

  it('rejects bare 5-digit pincodes without keyword prefix', () => {
    const s0 = createInitialAgentState('AWB4', 'ADDRESS_ISSUE', 'en');
    const d1 = processCustomerTurn(s0, 'House no is missing. Full address: Flat 302, Shanti Apartments, Sector 21, landmark Government school, 40002');
    expect(d1.action).toBe('await_pincode');
    expect(d1.rejectedPincode).toBe('40002');
    expect(d1.shouldWriteTms).toBe(false);
  });
});
