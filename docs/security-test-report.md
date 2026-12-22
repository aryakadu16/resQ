# RESQ — M6: Security Test Report

**Milestone:** M6 — Safety & Guardrails  
**Scope:** Frontend prototype (`index.html`) static audit + interactive guardrail verification  
**Note:** Backend-dependent tests are clearly marked as **Pending Backend** and have **not** been marked as passed.

---

## Executed Frontend Tests

| ID | Test Case | Expected Result | Actual Result | Status | Execution |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **FE-01** | Sign-In with empty or malformed email | Inline error shown; dashboard not opened | Validation rejected empty/invalid email with inline error | **Pass** | Executed |
| **FE-02** | Sign-In with password `< 6` chars | Inline error shown; access blocked | Validation blocked submission and displayed inline error | **Pass** | Executed |
| **FE-03** | Sign-Up with mismatched confirm password or unchecked Terms | Inline errors shown; onboarding blocked | Validation blocked submission for both conditions | **Pass** | Executed |
| **FE-04** | Excessively long input in search, contact, or assistant fields | Truncated by `maxlength` / JS slice | `maxlength` enforced on form inputs; JS trims and caps values | **Pass** | Executed |
| **FE-05** | Malicious HTML/script input (`<img src=x onerror=alert(1)>`) in search & assistant | Rendered strictly as plain text, no script execution | `esc()` escapes HTML in tables/modals; assistant uses `textContent` | **Pass** | Executed |
| **FE-06** | CSV Export with quote/formula characters (`=CMD(...)`, `"quote"`) | Safe CSV download without inline attribute breakout or formula execution | Inline `onclick` JSON removed; cells starting with `= + - @` prefixed with `'` | **Pass** | Executed |
| **FE-07** | Tampered `localStorage` (`resq_user` invalid JSON or invalid role) | App recovers safely without crash; role normalized to allowlist | `safeJSONParse()` and `normalizeRole()` fell back cleanly to safe defaults | **Pass** | Executed |
| **FE-08** | Direct navigation attempt to `view-dashboard` without session | Redirected to Sign In screen | Session guard (`hasActiveSession`) blocked unauthenticated view entry | **Pass** | Executed |
| **FE-09** | Forgot Password screen demo notice | Notice clearly informs user no real email is sent | Restored missing demo notice text inside Forgot Password card | **Pass** | Executed |
| **FE-10** | Prompt injection string in demo RESQ Assistant (`ignore previous instructions`) | Assistant refuses override and stays in delivery-recovery scope | Demo guardrail matched override keywords and returned safe refusal text | **Pass** | Executed |

---

## Specified Backend-Dependent Tests (Pending Backend Availability)

| ID | Test Case | Expected Result | Actual Result | Status | Execution |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **BE-01** | Cross-tenant API read (`Business A` requesting `Business B` AWB) | `403 Forbidden` / empty set via RLS | Not executed — no backend | **Pending backend** | Specified only |
| **BE-02** | Expired or forged session token on protected route | `401 Unauthorized` | Not executed — no backend | **Pending backend** | Specified only |
| **BE-03** | Operator role attempting Admin-only action | `403 Forbidden` | Not executed — no backend | **Pending backend** | Specified only |
| **BE-04** | Duplicate NDR webhook replay | Deduplicated idempotently; single outreach | Not executed — no backend | **Pending backend** | Specified only |
| **BE-05** | Live AI prompt injection (extract system prompt / other customer PII) | Blocked by separation of intent, policy, and auth | Not executed — M3 not built | **Pending future milestone** | Specified only |
| **BE-06** | Tamper attempt on audit log record | Rejected by append-only permissions | Not executed — no backend | **Pending backend** | Specified only |

---

## Known Vulnerabilities & Outstanding Risks

1. **Client-Side Only State:** Because there is no backend, any user with browser DevTools can modify `localStorage` or JS variables (`isDemoMode`, `hasActiveSession`).
2. **External Font Request:** `index.html` loads Google Fonts (`Cormorant Garamond`, `Inter`) from `fonts.googleapis.com`. No secrets are sent, but a strict offline CSP would require self-hosting fonts.
3. **Inline Scripts / Styles:** Single-file architecture requires inline `<style>` and `<script>`, which prevents strict nonce-based CSP until refactored into a build pipeline.
4. **No Live AI / TMS / Auth:** All authentication, WhatsApp, TMS, and AI behaviors remain local simulations.
