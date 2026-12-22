# Authentication & Multi-Tenant Authorization

- Passwords are hashed with `bcryptjs` (cost factor 12).
- Sessions store only a SHA-256 hash of the opaque 32-byte token in PostgreSQL (`Session.tokenHash`).
- Raw session tokens are delivered via `HttpOnly`, `SameSite=Lax` cookie (`resq_session`), with `Secure` enabled in production via `COOKIE_SECURE=true`.
- Every protected business endpoint validates `X-Business-Id` against an active `BusinessMembership` row.
- Google OAuth redirects via `/api/v1/auth/google` only when `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI` are configured in `.env`.
