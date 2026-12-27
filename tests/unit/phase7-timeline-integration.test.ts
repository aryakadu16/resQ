import { beforeEach, describe, expect, it, vi } from 'vitest';

const timelineTable = new Map<string, any>();
const idempotencyTable = new Map<string, any>();

vi.mock('../../src/database/prisma', () => ({
  prisma: {
    tmsIdempotencyRecord: {
      findUnique: vi.fn(async ({ where }: any) => idempotencyTable.get(where.idempotencyKey) ?? null),
      create: vi.fn(async ({ data }: any) => {
        if (idempotencyTable.has(data.idempotencyKey)) {
          const err: any = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        const row = { ...data, createdAt: new Date(), updatedAt: new Date() };
        idempotencyTable.set(data.idempotencyKey, row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const updated = { ...idempotencyTable.get(where.idempotencyKey), ...data, updatedAt: new Date() };
        idempotencyTable.set(where.idempotencyKey, updated);
        return updated;
      }),
    },
    shipmentTimelineEvent: {
      create: vi.fn(async ({ data }: any) => {
        if (timelineTable.has(data.dedupKey)) {
          const err: any = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        const row = { ...data, createdAt: new Date() };
        timelineTable.set(data.dedupKey, row);
        return row;
      }),
      findMany: vi.fn(async ({ where }: any) =>
        Array.from(timelineTable.values())
          .filter((r) => r.shipmentRef === where.shipmentRef)
          .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
      ),
    },
  },
}));

import { recordShipmentTimelineEvent, getShipmentTimeline } from '../../src/services/shipmentTimeline.service';
import { SafeTmsWriteService } from '../../src/services/tmsWrite.service';
import { DelliveryApiError } from '../../src/services/dellivery.client';

describe('Phase 7 — Complete Shipment Timeline Integration', () => {
  beforeEach(() => {
    timelineTable.clear();
    idempotencyTable.clear();
    vi.clearAllMocks();
  });

  it('records NDR lifecycle events in chronological order without PII leakage', async () => {
    await recordShipmentTimelineEvent({
      shipmentRef: 'AWB700',
      eventType: 'NDR_DETECTED',
      dedupDiscriminator: 'ndr_700',
      metadata: { reasonCode: 'ADDRESS_ISSUE', phone: '9999988888', address: '12 MG Road' },
    });
    await recordShipmentTimelineEvent({
      shipmentRef: 'AWB700',
      eventType: 'CONVERSATION_STARTED',
      actorType: 'agent',
      dedupDiscriminator: 'conv_700',
      metadata: { channel: 'whatsapp', language: 'en' },
    });
    await recordShipmentTimelineEvent({
      shipmentRef: 'AWB700',
      eventType: 'CUSTOMER_CONTACTED',
      actorType: 'agent',
      dedupDiscriminator: 'conv_700:opening',
      metadata: { channel: 'whatsapp' },
    });

    const timeline = await getShipmentTimeline('AWB700');
    expect(timeline.map((e: { eventType: string }) => e.eventType)).toEqual([
      'NDR_DETECTED',
      'CONVERSATION_STARTED',
      'CUSTOMER_CONTACTED',
    ]);
    expect(timeline[0].metadata.phone).toBe('[REDACTED]');
    expect(timeline[0].metadata.address).toBe('[REDACTED]');
  });

  it('records confirmed action only on TMS success and never on failure', async () => {
    const mockFail: any = {
      bookReattempt: vi.fn(async () => {
        throw new DelliveryApiError('Upstream 500', 500, false, false);
      }),
      getShipment: vi.fn(),
    };
    const writer = new SafeTmsWriteService(mockFail);

    const tomorrow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
if (tomorrow.getUTCDay() === 0) tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
const targetDate = tomorrow.toISOString().slice(0, 10);

await expect(writer.bookReattempt('AWB701', targetDate, 'morning', 'test', true)).rejects.toThrow();

    const events = await getShipmentTimeline('AWB701');
    const types = events.map((e: { eventType: string }) => e.eventType);
    expect(types).toContain('TMS_WRITEBACK_FAILED');
    expect(types).not.toContain('REATTEMPT_CONFIRMED');
  });

  it('records STOP/opt-out and human takeover events without duplicating on retries', async () => {
    await recordShipmentTimelineEvent({
      shipmentRef: 'AWB702',
      eventType: 'CUSTOMER_OPTED_OUT',
      actorType: 'customer',
      dedupDiscriminator: 'conv_702:opt_out',
      metadata: { source: 'whatsapp' },
    });
    await recordShipmentTimelineEvent({
      shipmentRef: 'AWB702',
      eventType: 'CUSTOMER_OPTED_OUT',
      actorType: 'customer',
      dedupDiscriminator: 'conv_702:opt_out',
      metadata: { source: 'whatsapp' },
    });
    await recordShipmentTimelineEvent({
      shipmentRef: 'AWB702',
      eventType: 'HUMAN_TAKEOVER',
      actorType: 'operator',
      dedupDiscriminator: 'conv_702:takeover',
      metadata: { reason: 'abusive_message' },
    });

    const events = await getShipmentTimeline('AWB702');
    expect(events).toHaveLength(2);
    expect(events.map((e: { eventType: string }) => e.eventType)).toEqual(['CUSTOMER_OPTED_OUT', 'HUMAN_TAKEOVER']);
  });
});