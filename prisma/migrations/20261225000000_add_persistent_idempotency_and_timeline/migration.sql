CREATE TABLE IF NOT EXISTS "TmsIdempotencyRecord" (
    "id" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "awb" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "responseJson" JSONB,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TmsIdempotencyRecord_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "TmsIdempotencyRecord_idempotencyKey_key"
ON "TmsIdempotencyRecord"("idempotencyKey");

CREATE INDEX IF NOT EXISTS "TmsIdempotencyRecord_awb_action_idx"
ON "TmsIdempotencyRecord"("awb", "action");

CREATE TABLE IF NOT EXISTS "ShipmentTimelineEvent" (
    "id" TEXT NOT NULL,
    "dedupKey" TEXT NOT NULL,
    "shipmentRef" TEXT NOT NULL,
    "businessId" TEXT,
    "eventType" TEXT NOT NULL,
    "actorType" TEXT NOT NULL DEFAULT 'system',
    "metadata" JSONB NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShipmentTimelineEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ShipmentTimelineEvent_dedupKey_key"
ON "ShipmentTimelineEvent"("dedupKey");

CREATE INDEX IF NOT EXISTS "ShipmentTimelineEvent_shipmentRef_occurredAt_idx"
ON "ShipmentTimelineEvent"("shipmentRef", "occurredAt");

CREATE INDEX IF NOT EXISTS "ShipmentTimelineEvent_businessId_eventType_idx"
ON "ShipmentTimelineEvent"("businessId", "eventType");
