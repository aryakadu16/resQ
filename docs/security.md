# RESQ Backend Security Implementation (M6 Alignment)

## Implemented in Backend
- Server-side session authentication and logout revocation
- Password hashing (`bcryptjs`) and password reset token invalidation
- Role-based access control (`PLATFORM_ADMIN`, `BUSINESS_ADMIN`, `OPERATIONS_MANAGER`, `OPERATIONS_STAFF`)
- Multi-tenant scoping on every business-owned query via verified `BusinessMembership`
- Helmet security headers, explicit CORS origin allowlist, general & auth rate limiting
- Zod schema validation and standardized non-leaking error responses
- Pino structured logging with automatic secret/cookie redaction
- HMAC-SHA256 webhook signature verification and event deduplication
- `AuditEvent` recording for auth, business creation, and recovery case creation

## Pending Future Integrations
- Live Google OAuth callback token exchange (requires Google Cloud credentials)
- Live Meta WhatsApp Business API & TMS write-back adapters (M2 / M4)
- Live LLM inference engine behind `GuardrailedPlaceholderAiService` (M3)
