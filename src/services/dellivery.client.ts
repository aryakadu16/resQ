import { logger } from '../config/logger';
import { env } from '../config/env';

export type SlotType = 'morning' | 'afternoon' | 'evening';

export interface DelliveryNdrItem {
  ndr_id?: string;
  id?: string;
  awb: string;
  brand?: string;
  reason_code: string;
  courier_remark?: string;
  attempt_no?: number;
  attempted_at?: string;
  payment_mode?: string;
  cod_amount?: number;
  customer?: { name?: string; phone?: string; preferred_language?: string | null };
  address?: { line1?: string; city?: string; pincode?: string };
}

export interface DelliveryNdrPage {
  data?: DelliveryNdrItem[];
  items?: DelliveryNdrItem[];
  ndrs?: DelliveryNdrItem[];
  next_page: number | null;
}

export interface PincodeServiceability {
  pincode: string;
  serviceable: boolean;
  city?: string;
  state?: string;
  raw?: Record<string, unknown>;
}

export interface DelliveryClientOptions {
  baseUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
  maxRequestsPerMinute?: number;
  maxRetries?: number;
}

export class DelliveryApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly isTimeout = false,
    public readonly isAmbiguous = false
  ) {
    super(message);
    this.name = 'DelliveryApiError';
  }
}

class SlidingWindowRateLimiter {
  private timestamps: number[] = [];
  constructor(private readonly maxRequests: number, private readonly windowMs = 60_000) {}

  async acquire(): Promise<void> {
    const now = Date.now();
    this.timestamps = this.timestamps.filter((t) => now - t < this.windowMs);
    if (this.timestamps.length >= this.maxRequests) {
      const waitMs = Math.max(50, this.windowMs - (now - this.timestamps[0]) + 25);
      await new Promise((r) => setTimeout(r, waitMs));
      return this.acquire();
    }
    this.timestamps.push(Date.now());
  }
}

const sharedLimiters = new Map<string, SlidingWindowRateLimiter>();

function getLimiterForKey(keyId: string, maxRpm: number): SlidingWindowRateLimiter {
  const bucket = keyId.slice(-8) || 'default';
  if (!sharedLimiters.has(bucket)) {
    sharedLimiters.set(bucket, new SlidingWindowRateLimiter(maxRpm, 60_000));
  }
  return sharedLimiters.get(bucket)!;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class DelliveryTmsClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly maxRpm: number;
  private readonly maxRetries: number;

  constructor(options: DelliveryClientOptions = {}) {
    this.baseUrl = (options.baseUrl || env.DELLIVERY_TMS_BASE_URL).replace(/\/+$/, '');
    this.apiKey = options.apiKey ?? env.DELLIVERY_TMS_API_KEY;
    this.timeoutMs = options.timeoutMs ?? env.DELLIVERY_TMS_TIMEOUT_MS;
    this.maxRpm = options.maxRequestsPerMinute ?? 30;
    this.maxRetries = options.maxRetries ?? 3;
  }

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    opts: { body?: unknown; idempotencyKey?: string; allowRetry?: boolean } = {}
  ): Promise<T> {
    if (!this.apiKey) {
      throw new DelliveryApiError('Dellivery TMS API key is not configured.', 503, false, false);
    }

    const limiter = getLimiterForKey(this.apiKey, this.maxRpm);
    const url = `${this.baseUrl}${path}`;
    const allowRetry = opts.allowRetry ?? method === 'GET';
    let attempt = 0;

    while (true) {
      attempt += 1;
      await limiter.acquire();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const res = await fetch(url, {
          method,
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
            ...(opts.idempotencyKey ? { 'Idempotency-Key': opts.idempotencyKey } : {}),
          },
          ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
        });

        clearTimeout(timer);

        if (res.status === 429 && attempt <= this.maxRetries) {
          const retryAfter = Number(res.headers.get('retry-after') || '2');
          const waitMs = (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000) + Math.floor(Math.random() * 250);
          logger.warn({ method, path, status: 429, attempt, waitMs }, 'Dellivery TMS rate limited; waiting Retry-After');
          await sleep(waitMs);
          continue;
        }

        if (res.status >= 500 && res.status <= 599 && attempt <= this.maxRetries && (allowRetry || Boolean(opts.idempotencyKey))) {
          const backoff = Math.min(8000, 300 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 200);
          logger.warn({ method, path, status: res.status, attempt, backoff }, 'Dellivery TMS transient 5xx; retrying');
          await sleep(backoff);
          continue;
        }

        const data = (await res.json().catch(() => ({}))) as T;
        if (!res.ok) {
          const msg = (data as any)?.message || (data as any)?.error || `Dellivery TMS HTTP ${res.status}`;
          throw new DelliveryApiError(String(msg), res.status, false, res.status >= 500);
        }

        return data;
      } catch (err: any) {
        clearTimeout(timer);
        if (err instanceof DelliveryApiError) throw err;

        const isTimeout = err?.name === 'AbortError';
        if (attempt <= this.maxRetries && allowRetry && !isTimeout) {
          const backoff = Math.min(6000, 250 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 150);
          await sleep(backoff);
          continue;
        }

        // Write operations that time out are ambiguous and MUST be reconciled via GET /v1/shipments/{awb}.
        throw new DelliveryApiError(
          isTimeout ? `Dellivery TMS request timed out after ${this.timeoutMs}ms` : err?.message || 'Dellivery TMS network error',
          isTimeout ? 504 : 502,
          isTimeout,
          method === 'POST'
        );
      }
    }
  }

  async getNdrFeed(params: { status?: 'open' | 'closed'; page?: number; perPage?: number; awb?: string } = {}): Promise<DelliveryNdrPage> {
    const qs = new URLSearchParams();
    qs.set('status', params.status || 'open');
    qs.set('page', String(params.page || 1));
    qs.set('per_page', String(Math.min(50, params.perPage || 50)));
    if (params.awb) qs.set('awb', params.awb);
    return this.request<DelliveryNdrPage>('GET', `/v1/ndr?${qs.toString()}`);
  }

  async getAllNdrEvents(status: 'open' | 'closed' = 'open', maxPages = 40): Promise<DelliveryNdrItem[]> {
    const results: DelliveryNdrItem[] = [];
    let page: number | null = 1;
    let count = 0;
    while (page !== null && count < maxPages) {
      count += 1;
      const res = await this.getNdrFeed({ status, page, perPage: 50 });
      const batch = res.data || res.items || res.ndrs || [];
      results.push(...batch);
      page = res.next_page ?? null;
    }
    return results;
  }

  async getShipment(awb: string): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('GET', `/v1/shipments/${encodeURIComponent(awb)}`);
  }

  async validatePincode(pincode: string): Promise<PincodeServiceability> {
    if (!/^\d{6}$/.test(pincode)) {
      return { pincode, serviceable: false };
    }
    try {
      const data = await this.request<Record<string, unknown>>('GET', `/v1/pincodes/${encodeURIComponent(pincode)}`);
      const serviceable = Boolean(data.serviceable ?? data.is_serviceable ?? data.active ?? data.supported ?? false);
      return {
        pincode,
        serviceable,
        city: typeof data.city === 'string' ? data.city : undefined,
        state: typeof data.state === 'string' ? data.state : undefined,
        raw: data,
      };
    } catch (err) {
      if (err instanceof DelliveryApiError && err.statusCode === 404) {
        return { pincode, serviceable: false };
      }
      throw err;
    }
  }

  async bookReattempt(awb: string, body: { date: string; slot: SlotType; note?: string }, idempotencyKey: string) {
    return this.request<Record<string, unknown>>('POST', `/v1/shipments/${encodeURIComponent(awb)}/reattempt`, {
      body,
      idempotencyKey,
      allowRetry: false,
    });
  }

  async updateAddress(awb: string, body: { line1: string; landmark: string; city: string; pincode: string }, idempotencyKey: string) {
    return this.request<Record<string, unknown>>('POST', `/v1/shipments/${encodeURIComponent(awb)}/address`, {
      body,
      idempotencyKey,
      allowRetry: false,
    });
  }

  async convertToPrepaid(awb: string, idempotencyKey: string) {
    return this.request<Record<string, unknown>>('POST', `/v1/shipments/${encodeURIComponent(awb)}/payment-mode`, {
      body: { mode: 'prepaid' },
      idempotencyKey,
      allowRetry: false,
    });
  }

  async requestRto(awb: string, reason: string, idempotencyKey: string) {
    return this.request<Record<string, unknown>>('POST', `/v1/shipments/${encodeURIComponent(awb)}/rto`, {
      body: { reason },
      idempotencyKey,
      allowRetry: false,
    });
  }

  async optOut(awb: string, idempotencyKey: string) {
    return this.request<Record<string, unknown>>('POST', `/v1/shipments/${encodeURIComponent(awb)}/opt-out`, {
      body: {},
      idempotencyKey,
      allowRetry: false,
    });
  }

  async registerWebhook(url: string) {
    return this.request<Record<string, unknown>>('POST', '/v1/webhooks', { body: { url }, allowRetry: false });
  }
}
