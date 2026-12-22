# RESQ — M6: Security Implementation Matrix

Allowed statuses: `Implemented`, `Documented`, `Pending backend`, `Pending future milestone`, `Not applicable`.

| Requirement | Current state | Action taken | Verification | Status | Dependency |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Auth input validation & explicit simulated notices | Partially present; forgot-password notice missing | Restored forgot-password notice; added Google "(Simulated)" label & `maxlength` | FE-01, FE-02, FE-03, FE-09 | Implemented | Backend auth in future phase |
| Frontend route/session guard | Missing (`showView('dashboard')` always allowed) | Added `hasActiveSession` guard redirecting to Sign In | FE-08 | Implemented | Real server-side auth & sessions |
| Role allowlist normalization | Missing (`localStorage` role trusted directly) | Added `normalizeRole()` restricting roles to allowlist | FE-07 | Implemented | Server-side RBAC |
| Safe `localStorage` JSON parsing | Missing (`JSON.parse` unguarded) | Added `safeJSONParse()` with try/catch fallback | FE-07 | Implemented | N/A |
| Multi-tenant isolation & RLS | No backend/DB | Documented tenant isolation model & RLS policies | Architecture review | Documented | Backend / Database (e.g., Supabase) |
| Data privacy & PII masking | Phone numbers already masked in tables | Audited storage (no passwords/tokens stored); documented retention/deletion | Code audit | Implemented | Backend retention & access logging |
| XSS prevention (`esc()` & `textContent`) | Mostly safe; inline CSV `onclick` unsafe | Removed inline `JSON.stringify` in `onclick`; added `exportCurrentShipmentsCSV()` | FE-05, FE-06 | Implemented | Server-side validation & CSP |
| CSV formula-injection neutralization | Missing | Prefixed leading `= + - @` cells with `'` in `downloadCSV()` | FE-06 | Implemented | N/A |
| Input length limits | Missing on several inputs | Added `maxlength` & JS slice guards on forms/search/chat | FE-04 | Implemented | Server-side schema validation |
| API security (rate limit, CORS, CSRF, HMAC) | No backend API | Documented required controls in `docs/security.md` | Spec review | Pending backend | Backend API server |
| AI safety & prompt-injection guardrails | Demo assistant only | Added keyword refusal in demo assistant; documented 6-step separation model | FE-10 | Documented | M3 AI Customer Assistant |
| Human escalation handover context | Static demo UI | Documented required handover fields & pause lock | Spec review | Pending future milestone | M5 Operations Console / Backend |
| Delivery action safeguards (idempotency, state machine) | Simulated client status update | Documented idempotency & transition rules | Spec review | Pending future milestone | M4 TMS Write-back |
| Audit logging & tamper protection | No backend log store | Documented schema, prohibited fields & append-only storage | Spec review | Pending backend | Backend logging infrastructure |
