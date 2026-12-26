# RESQ | Dellivery NDR Rescue — Discovery Note (M1)

**Product:** RESQ (*Rescue. Resolve. Deliver.*)
**Context:** 5-day FDE pilot for Dellivery (2,000 D2C brands, ~18% COD first-attempt NDR rate, ₹150–₹200 RTO cost per failed parcel).

## 1. Users & Stakeholders
- **Ritu Malhotra** — Head of Last-Mile Operations, Dellivery (pilot sponsor, RTO & cost-per-rescue owner).
- **Karan** — TMS Engineer (API integration, rate limits, idempotency, webhook reliability).
- **Fatima** — NDR Desk Lead, 40-person Gurugram operations team (human takeover, escalations, daily queue).
- **Pilot D2C Brands** — Wakefit, Plum, boAt, Sugar Cosmetics, Mamaearth, Bewakoof, Snitch, Lenskart Lite, The Souled Store, Bombay Shaving Co.
- **End Customers** — Recipients communicating in English (`en`), Hinglish (`hinglish`), Hindi (`hi`), and Tamil (`ta`).

## 2. Current Process & Core Problem
1. Delivery attempt fails and the courier logs an NDR code in the TMS.
2. Gurugram ops staff export/check spreadsheets manually and call customers individually.
3. Only **~35%** of customers are reached—often after the parcel is already marked for RTO.
4. Staff manually interpret responses and re-enter reschedules or address updates in the TMS.

**Pain points:** Slow first contact, low reachability, manual re-entry errors, inconsistent follow-ups, and limited RTO/resolution visibility.

## 3. Proposed RESQ Workflow
1. **Ingest:** Poll Dellivery TMS (`GET /v1/ndr?status=open&page=1&per_page=50`) at ≤30 req/min alongside webhook ingestion so dropped webhooks do not lose events.
2. **Reach (<30 min):** Contact the customer in their detected/preferred language (`en`, `hinglish`, `hi`, `ta`).
3. **Resolve:** Deterministic conversation agent collects a valid delivery slot/date, corrected address with landmark and 6-digit pincode, COD-to-prepaid confirmation, or cancellation/RTO confirmation; enforces a single reminder on non-response.
4. **Validate:** Enforces Asia/Kolkata dates (today to +3 days, no Sundays, slots `morning|afternoon|evening`) and checks pincode serviceability (`GET /v1/pincodes/{pincode}`) before address write-back.
5. **Safe Write-Back:** Persists a deterministic `Idempotency-Key` in PostgreSQL (`TmsIdempotencyRecord`) before calling Dellivery write endpoints; reconciles ambiguous timeouts via `GET /v1/shipments/{awb}` to prevent duplicate reattempts.
6. **Operate:** Operations console surfaces live shipments, filters, conversation views, full shipment timelines (`ShipmentTimelineEvent`), human takeover, and recovery KPIs.

## 4. Success Metrics (4-Week Pilot)
| Metric | Baseline | 4-Week Target |
|---|---|---|
| Pilot brand RTO rate | 31% | **< 24%** |
| Re-attempt success rate | — | **> 70%** |
| Median time to resolve | Manual (>hours) | **< 2 hours** |
| Operating cost per rescued shipment | — | **< ₹10** |

## 5. Scope & Non-Scope
- **In Scope:** Dellivery TMS polling & idempotent write-back, multilingual conversation agent (`en`, `hinglish`, `hi`, `ta`), pincode serviceability check, `STOP` opt-out suppression, human takeover, shipment timeline, operations console, eval API (`/api/eval/conversations`), and 300-conversation eval harness.
- **Out of Scope:** Operating courier fleets, unvalidated LLM write-backs, promising refunds/discounts/free delivery, and outreach triggered from historical imports. Live Meta WhatsApp Cloud API delivery is optional alongside the supported web chat/sandbox channel.

## 6. Risks & Mitigations
| Risk | Mitigation |
|---|---|
| TMS 429 rate limits / 5xx errors | Shared 30 req/min sliding-window limiter, `Retry-After` honoring on 429, exponential backoff with jitter on 5xx |
| Dropped TMS write responses / duplicate reattempts | Pre-persisted SHA-256 `Idempotency-Key` in `TmsIdempotencyRecord` + `GET /v1/shipments/{awb}` reconciliation on ambiguous timeouts |
| Dropped webhooks | Continuous polling stays active alongside webhook ingestion |
| PII exposure in logs / LLM prompts | AES-256-GCM encryption at rest, phone masking/hashing, and zero raw PII in logs or prompts |
| Abusive, refusal, or `STOP` messages | Immediate polite closure + human takeover on abuse/refusal; `STOP` suppresses further replies and calls `POST /v1/shipments/{awb}/opt-out` |
| Unauthorized promises | Strict no-discount/no-refund guardrails in the agent |