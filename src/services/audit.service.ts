import { prisma } from '../database/prisma';
import { logger } from '../config/logger';
import { Prisma } from '@prisma/client';

export interface AuditInput {
  businessId?: string | null;
  actorId?: string | null;
  actorType: 'user' | 'system' | 'ai' | 'webhook';
  actionType: string;
  shipmentRef?: string | null;
  outcome: 'success' | 'denied' | 'failed';
  metadata?: Prisma.InputJsonValue;
}

export async function recordAuditEvent(input: AuditInput): Promise<void> {
  try {
    await prisma.auditEvent.create({
      data: {
        businessId: input.businessId ?? null,
        actorId: input.actorId ?? null,
        actorType: input.actorType,
        actionType: input.actionType,
        shipmentRef: input.shipmentRef ?? null,
        outcome: input.outcome,
        metadata: input.metadata,
      },
    });
  } catch (err) {
    logger.error({ err, actionType: input.actionType }, 'Failed to persist audit event');
  }
}
