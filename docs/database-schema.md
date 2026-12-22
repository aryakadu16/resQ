# RESQ Database Schema Summary

Authoritative schema: `prisma/schema.prisma` (PostgreSQL).

- **Identity:** `User`, `Session`, `PasswordResetToken`, `BusinessMembership`, `Invitation`
- **Business & Onboarding:** `Business`, `BusinessSettings`, `OnboardingRecord`
- **Delivery:** `Customer` (masked phone + SHA-256 hash), `Shipment`, `ShipmentEvent`, `NdrRecord`
- **Operations & Recovery:** `Conversation`, `Message`, `RecoveryCase` (with unique `idempotencyKey`)
- **Platform:** `IntegrationConfig`, `WebhookEvent` (deduplicated by `provider + externalEventId`), `Notification`, `SupportRequest`, `AuditEvent`
