# RESQ Backend Architecture

- **Runtime:** Node.js 20+, TypeScript 5
- **Framework:** Express.js (modular monolith)
- **Database:** PostgreSQL with Prisma ORM
- **Validation:** Zod
- **Documentation:** OpenAPI 3.0 served at `/api/v1/docs`
- **Logging:** Structured Pino JSON logs with secret/PII redaction

Every tenant-owned route enforces `requireAuth` → `requireTenant` (verifying `BusinessMembership` against `X-Business-Id`) → `requireRoles(...)` where privileged.
