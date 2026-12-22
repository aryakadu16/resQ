/**
 * M2 TMS Adapter Interface — prepares a clean boundary for live TMS integrations
 * (Delhivery, Shiprocket, BlueDart, etc.) without pretending a live connection exists.
 */
import { IntegrationProvider, RecoveryActionType } from '@prisma/client';

export interface NormalizedNdrEvent {
  externalEventId: string;
  awbNumber: string;
  orderId: string;
  courier: string;
  rawReason: string;
  attemptNumber: number;
  occurredAt: Date;
}

export interface TmsUpdateRequest {
  awbNumber: string;
  action: RecoveryActionType;
  details: Record<string, unknown>;
  idempotencyKey: string;
}

export interface TmsUpdateResult {
  confirmed: boolean;
  providerReferenceId?: string;
  errorMessage?: string;
}

export interface TmsAdapter {
  readonly provider: IntegrationProvider;
  normalizeWebhook(payload: unknown): NormalizedNdrEvent;
  requestDeliveryUpdate(req: TmsUpdateRequest): Promise<TmsUpdateResult>;
}

export class UnconfiguredTmsAdapter implements TmsAdapter {
  constructor(public readonly provider: IntegrationProvider) {}

  normalizeWebhook(_payload: unknown): NormalizedNdrEvent {
    throw new Error(`TMS adapter for ${this.provider} is not configured with live credentials (M2 pending).`);
  }

  async requestDeliveryUpdate(_req: TmsUpdateRequest): Promise<TmsUpdateResult> {
    return {
      confirmed: false,
      errorMessage: `Live TMS write-back for ${this.provider} is not yet configured (M4 pending).`,
    };
  }
}
