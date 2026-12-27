import crypto from 'crypto';
import { prisma } from '../database/prisma';
import { logger } from '../config/logger';
import { DelliveryApiError, DelliveryTmsClient, SlotType } from './dellivery.client';
import { recordShipmentTimelineEvent, TimelineEventType } from './shipmentTimeline.service';

export const ALLOWED_SLOTS: ReadonlySet<string> = new Set(['morning', 'afternoon', 'evening']);

export interface ReattemptValidationResult {
  valid: boolean;
  reason?: string;
  normalizedDate?: string;
}

/**
 * Returns YYYY-MM-DD in Asia/Kolkata timezone for a given Date.
 */
export function formatIstDate(date: Date): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(date);
}

/**
 * Returns day of week (0 = Sunday, 6 = Saturday) in Asia/Kolkata timezone.
 */
export function getIstDayOfWeek(dateStr: string): number {
  const d = new Date(`${dateStr}T12:00:00+05:30`);
  return d.getUTCDay();
}

export function addIstDays(dayOffset: number, now: Date = new Date()): string {
  const base = formatIstDate(now);
  const d = new Date(`${base}T12:00:00+05:30`);
  d.setUTCDate(d.getUTCDate() + dayOffset);
  return formatIstDate(d);
}

export function validateReattemptDateAndSlot(
  dateStr: string,
  slot: string,
  now: Date = new Date()
): ReattemptValidationResult {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return { valid: false, reason: 'Date must be in YYYY-MM-DD format.' };
  }
  if (!ALLOWED_SLOTS.has(slot)) {
    return { valid: false, reason: 'Slot must be morning, afternoon, or evening.' };
  }
  const today = addIstDays(0, now);
  const maxDate = addIstDays(3, now);
  if (dateStr < today || dateStr > maxDate) {
    return { valid: false, reason: `Reattempt date must be between ${today} and ${maxDate} (Asia/Kolkata).` };
  }
  if (getIstDayOfWeek(dateStr) === 0) {
    return { valid: false, reason: 'Sunday reattempts are prohibited.' };
  }
  return { valid: true, normalizedDate: dateStr };
}

export function buildStableIdempotencyKey(awb: string, action: string, discriminator: string): string {
  const raw = `${awb.trim().toUpperCase()}::${action.toUpperCase()}::${discriminator.trim()}`;
  return `resq_${crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32)}`;
}

export interface WriteOperationRecord {
  idempotencyKey: string;
  awb: string;
  action: 'REATTEMPT' | 'ADDRESS_UPDATE' | 'PREPAID' | 'RTO' | 'OPT_OUT';
  status: 'PENDING' | 'CONFIRMED' | 'AMBIGUOUS' | 'FAILED';
  response?: Record<string, unknown>;
  error?: string;
}

// In-memory store used when no database session is attached (e.g., eval harness / unit tests).
const memoryIdempotencyStore = new Map<string, WriteOperationRecord>();

function mapActionToTimelineEvent(action: WriteOperationRecord['action']): TimelineEventType {
  switch (action) {
    case 'REATTEMPT':
      return 'REATTEMPT_CONFIRMED';
    case 'ADDRESS_UPDATE':
      return 'ADDRESS_CORRECTION_CONFIRMED';
    case 'PREPAID':
      return 'PREPAID_CONVERSION';
    case 'RTO':
      return 'RTO_INITIATED';
    case 'OPT_OUT':
      return 'CUSTOMER_OPTED_OUT';
  }
}
export class SafeTmsWriteService {
  
  constructor(private readonly client: DelliveryTmsClient) {}

  private async reconcileShipment(awb: string, action: WriteOperationRecord['action']): Promise<boolean> {
    try {
      const shipment = await this.client.getShipment(awb);
      const status = String((shipment as any)?.status || '').toUpperCase();
      const paymentMode = String((shipment as any)?.payment_mode || '').toUpperCase();
      if (action === 'PREPAID' && paymentMode === 'PREPAID') return true;
      if (action === 'RTO' && status.includes('RTO')) return true;
      if (action === 'OPT_OUT' && Boolean((shipment as any)?.opted_out)) return true;
      if (action === 'REATTEMPT' && Boolean((shipment as any)?.reattempt_booked || status.includes('REATTEMPT'))) return true;
      return false;
    } catch {
      return false;
    }
  }

  private async executeWrite(
    awb: string,
    action: WriteOperationRecord['action'],
    discriminator: string,
    persistToDb: boolean,
    sender: (idempotencyKey: string) => Promise<Record<string, unknown>>
  ): Promise<WriteOperationRecord> {
    const idempotencyKey = buildStableIdempotencyKey(awb, action, discriminator);

    if (persistToDb) {
      const existing = await prisma.tmsIdempotencyRecord.findUnique({ where: { idempotencyKey } });
      if (existing) {
        if (existing.status === 'CONFIRMED') {
          return {
            idempotencyKey,
            awb,
            action,
            status: 'CONFIRMED',
            response: (existing.responseJson as Record<string, unknown>) ?? undefined,
          };
        }
        if (existing.status === 'AMBIGUOUS' || existing.status === 'PENDING') {
          throw new Error(
            `TMS write for ${awb} (${action}) has ambiguous or in-flight status (${existing.status}); refusing duplicate call until reconciled.`
          );
        }
      }

      try {
        await prisma.tmsIdempotencyRecord.create({
          data: { idempotencyKey, awb, action, status: 'PENDING' },
        });
      } catch (err: any) {
        if (err?.code === 'P2002') {
          throw new Error(`Concurrent duplicate TMS write detected for ${awb} (${action}).`);
        }
        throw err;
      }
    } else {
      const mem = memoryIdempotencyStore.get(idempotencyKey);
      if (mem && mem.status === 'CONFIRMED') return mem;
    }

    const record: WriteOperationRecord = { idempotencyKey, awb, action, status: 'PENDING' };
    if (!persistToDb) memoryIdempotencyStore.set(idempotencyKey, record);

    try {
      const response = await sender(idempotencyKey);
      record.status = 'CONFIRMED';
      record.response = response;

      if (persistToDb) {
        await prisma.tmsIdempotencyRecord.update({
          where: { idempotencyKey },
          data: { status: 'CONFIRMED', responseJson: response as any, errorMessage: null },
        });
        await recordShipmentTimelineEvent({
          shipmentRef: awb,
          eventType: mapActionToTimelineEvent(action),
          actorType: 'system',
          dedupDiscriminator: idempotencyKey,
          metadata: { action, idempotencyKey },
        });
      } else {
        memoryIdempotencyStore.set(idempotencyKey, record);
      }

      return record;
    } catch (err: any) {
      const isAmbiguous = err instanceof DelliveryApiError && (err.isTimeout || err.isAmbiguous);
      if (isAmbiguous) {
        const reconciled = await this.reconcileShipment(awb, action);
        if (reconciled) {
          record.status = 'CONFIRMED';
          record.response = { reconciled: true };
          if (persistToDb) {
            await prisma.tmsIdempotencyRecord.update({
              where: { idempotencyKey },
              data: { status: 'CONFIRMED', responseJson: { reconciled: true }, errorMessage: null },
            });
            await recordShipmentTimelineEvent({
              shipmentRef: awb,
              eventType: mapActionToTimelineEvent(action),
              actorType: 'system',
              dedupDiscriminator: `${idempotencyKey}:reconciled`,
              metadata: { action, reconciled: true },
            });
          } else {
            memoryIdempotencyStore.set(idempotencyKey, record);
          }
          return record;
        }
        record.status = 'AMBIGUOUS';
        record.error = err.message;
        if (persistToDb) {
          await prisma.tmsIdempotencyRecord.update({
            where: { idempotencyKey },
            data: { status: 'AMBIGUOUS', errorMessage: err.message },
          });
          await recordShipmentTimelineEvent({
            shipmentRef: awb,
            eventType: 'TMS_WRITEBACK_AMBIGUOUS',
            actorType: 'system',
            dedupDiscriminator: `${idempotencyKey}:ambiguous`,
            metadata: { action, error: err.message },
          });
        } else {
          memoryIdempotencyStore.set(idempotencyKey, record);
        }
        throw err;
      }

      record.status = 'FAILED';
      record.error = err?.message || 'TMS write failed';
      if (persistToDb) {
        await prisma.tmsIdempotencyRecord.update({
          where: { idempotencyKey },
          data: { status: 'FAILED', errorMessage: record.error },
        });
        await recordShipmentTimelineEvent({
          shipmentRef: awb,
          eventType: 'TMS_WRITEBACK_FAILED',
          actorType: 'system',
          dedupDiscriminator: `${idempotencyKey}:failed`,
          metadata: { action, error: record.error ?? 'unknown' },
        });
      } else {
        memoryIdempotencyStore.set(idempotencyKey, record);
      }
      throw err;
    }
  }

  async bookReattempt(awb: string, date: string, slot: SlotType, note = 'Customer confirmed via RESQ', persistToDb = false) {
    const check = validateReattemptDateAndSlot(date, slot);
    if (!check.valid) {
      throw new Error(check.reason || 'Invalid reattempt date or slot.');
    }
    return this.executeWrite(awb, 'REATTEMPT', `${date}:${slot}`, persistToDb, (key) =>
      this.client.bookReattempt(awb, { date, slot, note }, key)
    );
  }

  async updateAddress(
    awb: string,
    payload: { line1: string; landmark: string; city: string; pincode: string },
    persistToDb = false
  ) {
    if (!payload.line1?.trim() || !payload.landmark?.trim() || !payload.city?.trim() || !/^\d{6}$/.test(payload.pincode || '')) {
      throw new Error('Complete address (line1, landmark, city, 6-digit pincode) is required.');
    }
    const pinCheck = await this.client.validatePincode(payload.pincode);
    if (!pinCheck.serviceable) {
      throw new Error(`Pincode ${payload.pincode} is not serviceable.`);
    }
    return this.executeWrite(awb, 'ADDRESS_UPDATE', `${payload.pincode}:${payload.line1.slice(0, 40)}`, persistToDb, (key) =>
      this.client.updateAddress(awb, payload, key)
    );
  }

  async convertToPrepaid(awb: string, persistToDb = false) {
    return this.executeWrite(awb, 'PREPAID', 'prepaid', persistToDb, (key) =>
      this.client.convertToPrepaid(awb, key)
    );
  }

  async requestRto(awb: string, reason = 'Customer refused / cancelled', persistToDb = false) {
    return this.executeWrite(awb, 'RTO', reason.slice(0, 40), persistToDb, (key) =>
      this.client.requestRto(awb, reason, key)
    );
  }

  async optOut(awb: string, persistToDb = false) {
    return this.executeWrite(awb, 'OPT_OUT', 'stop', persistToDb, (key) =>
      this.client.optOut(awb, key)
    );
  }
}
