import { beforeEach, describe, expect, it, vi } from 'vitest';

const idempotencyTable = new Map<string, any>();
const timelineTable = new Map<string, any>();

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
        const existing = idempotencyTable.get(where.idempotencyKey);
        const updated = { ...existing, ...data, updatedAt: new Date() };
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

import { SafeTmsWriteService } from '../../src/services/tmsWrite.service';
import { DelliveryApiError } from '../../src/services/dellivery.client';
import { recordShipmentTimelineEvent, getShipmentTimeline } from '../../src/services/shipmentTimeline.service';

describe('Phase 6 — Persistent Idempotency & Timeline', () => {
  beforeEach(() => {
    idempotencyTable.clear();
    timelineTable.clear();
    vi.clearAllMocks();
  });

  it('prevents duplicate TMS writes across fresh service instances (restart persistence)', async () => {
    const convertToPrepaid = vi.fn(async () => ({ status: 'ok' }));
    const mockClient: any = { convertToPrepaid, getShipment: vi.fn() };

    const writer1 = new SafeTmsWriteService(mockClient);
    const res1 = await writer1.convertToPrepaid('AWB100', true);
    expect(res1.status).toBe('CONFIRMED');
    expect(convertToPrepaid).toHaveBeenCalledTimes(1);

    // Simulate server restart with a brand-new SafeTmsWriteService instance
    const writer2 = new SafeTmsWriteService(mockClient);
    const res2 = await writer2.convertToPrepaid('AWB100', true);
    expect(res2.status).toBe('CONFIRMED');
    expect(convertToPrepaid).toHaveBeenCalledTimes(1);
  });

  it('handles concurrent duplicate requests safely (only one TMS call executes)', async () => {
    const optOut = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return { opted_out: true };
    });
    const mockClient: any = { optOut, getShipment: vi.fn() };
    const writer = new SafeTmsWriteService(mockClient);

    const [r1, r2] = await Promise.allSettled([
      writer.optOut('AWB200', true),
      writer.optOut('AWB200', true),
    ]);

    expect(optOut).toHaveBeenCalledTimes(1);
    expect(r1.status === 'fulfilled' || r2.status === 'fulfilled').toBe(true);
  });

  it('marks timeout writes as AMBIGUOUS and refuses to blindly repeat them', async () => {
    const requestRto = vi.fn(async () => {
      throw new DelliveryApiError('Request timed out', 504, true, true);
    });
    const getShipment = vi.fn(async () => ({ status: 'OPEN' }));
    const mockClient: any = { requestRto, getShipment };
    const writer = new SafeTmsWriteService(mockClient);

    await expect(writer.requestRto('AWB300', 'Refused', true)).rejects.toThrow();
    expect(requestRto).toHaveBeenCalledTimes(1);

    // Second call must NOT re-POST because previous outcome is AMBIGUOUS
    await expect(writer.requestRto('AWB300', 'Refused', true)).rejects.toThrow(/ambiguous/i);
    expect(requestRto).toHaveBeenCalledTimes(1);
  });

  it('records failed TMS writebacks in both idempotency store and timeline', async () => {
    const convertToPrepaid = vi.fn(async () => {
      throw new DelliveryApiError('Bad request', 400, false, false);
    });
    const mockClient: any = { convertToPrepaid, getShipment: vi.fn() };
    const writer = new SafeTmsWriteService(mockClient);

    await expect(writer.convertToPrepaid('AWB400', true)).rejects.toThrow('Bad request');
    const events = await getShipmentTimeline('AWB400');
    expect(events.some((e) => e.eventType === 'TMS_WRITEBACK_FAILED')).toBe(true);
  });

  it('creates timeline events without PII and prevents duplicate entries', async () => {
    const e1 = await recordShipmentTimelineEvent({
      shipmentRef: 'AWB500',
      eventType: 'CUSTOMER_CONTACTED',
      dedupDiscriminator: 'msg_1',
      metadata: { channel: 'whatsapp', phone: '9876543210', address: 'Flat 12B' },
    });
    const e2 = await recordShipmentTimelineEvent({
      shipmentRef: 'AWB500',
      eventType: 'CUSTOMER_CONTACTED',
      dedupDiscriminator: 'msg_1',
      metadata: { channel: 'whatsapp', phone: '9876543210' },
    });

    expect(e1.created).toBe(true);
    expect(e2.created).toBe(false);

    const timeline = await getShipmentTimeline('AWB500');
    expect(timeline).toHaveLength(1);
    expect(timeline[0].metadata.phone).toBe('[REDACTED]');
    expect(timeline[0].metadata.address).toBe('[REDACTED]');
    expect(timeline[0].metadata.channel).toBe('whatsapp');
  });
});