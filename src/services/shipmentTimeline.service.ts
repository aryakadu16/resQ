import crypto from 'crypto';
import { prisma } from '../database/prisma';
import { logger } from '../config/logger';

export type TimelineEventType =
  | 'NDR_DETECTED'
  | 'CUSTOMER_CONTACTED'
  | 'CONVERSATION_STARTED'
  | 'REATTEMPT_REQUESTED'
  | 'REATTEMPT_CONFIRMED'
  | 'ADDRESS_CORRECTION_REQUESTED'
  | 'ADDRESS_CORRECTION_CONFIRMED'
  | 'PREPAID_CONVERSION'
  | 'RTO_INITIATED'
  | 'CUSTOMER_OPTED_OUT'
  | 'HUMAN_TAKEOVER'
  | 'TMS_WRITEBACK_FAILED'
  | 'TMS_WRITEBACK_AMBIGUOUS'
  | 'CONVERSATION_RESOLVED'
  | 'CONVERSATION_CLOSED';

export interface RecordTimelineEventInput {
  shipmentRef: string;
  eventType: TimelineEventType;
  businessId?: string | null;
  actorType?: 'system' | 'agent' | 'operator' | 'customer';
  dedupDiscriminator?: string;
  metadata?: Record<string, string | number | boolean | null>;
  occurredAt?: Date;
}

const PII_KEY_PATTERN = /(phone|mobile|address|line1|line2|landmark|email|apikey|token|secret)/i;

function sanitizeMetadata(meta?: Record<string, string | number | boolean | null>): Record<string, string | number | boolean | null> {
  if (!meta) return {};
  const clean: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (PII_KEY_PATTERN.test(k)) {
      clean[k] = '[REDACTED]';
    } else if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) {
      clean[k] = typeof v === 'string' ? v.slice(0, 200) : v;
    }
  }
  return clean;
}

export function buildTimelineDedupKey(shipmentRef: string, eventType: TimelineEventType, discriminator?: string): string {
  const raw = `${shipmentRef.trim().toUpperCase()}::${eventType}::${(discriminator || 'default').trim()}`;
  return `evt_${crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32)}`;
}

/**
 * Records a PII-safe shipment timeline event idempotently.
 * Returns { created: false } if the same dedupKey was already stored.
 */
export async function recordShipmentTimelineEvent(input: RecordTimelineEventInput): Promise<{ created: boolean; dedupKey: string }> {
  const dedupKey = buildTimelineDedupKey(input.shipmentRef, input.eventType, input.dedupDiscriminator);
  const safeMeta = sanitizeMetadata(input.metadata);

  try {
    await prisma.shipmentTimelineEvent.create({
      data: {
        dedupKey,
        shipmentRef: input.shipmentRef.trim(),
        businessId: input.businessId ?? null,
        eventType: input.eventType,
        actorType: input.actorType ?? 'system',
        metadata: safeMeta,
        occurredAt: input.occurredAt ?? new Date(),
      },
    });
    return { created: true, dedupKey };
  } catch (err: any) {
    // Prisma unique constraint violation (P2002) => duplicate event prevented safely
    if (err?.code === 'P2002') {
      return { created: false, dedupKey };
    }
    logger.warn({ err, shipmentRef: input.shipmentRef, eventType: input.eventType }, 'Failed to record shipment timeline event');
    throw err;
  }
}

export async function getShipmentTimeline(shipmentRef: string) {
  return prisma.shipmentTimelineEvent.findMany({
    where: { shipmentRef: shipmentRef.trim() },
    orderBy: { occurredAt: 'asc' },
  });
}