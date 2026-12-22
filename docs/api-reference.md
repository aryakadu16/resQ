# RESQ API Reference (v1)

Interactive Swagger UI is served at `GET /api/v1/docs`.

Base URL: `/api/v1`

- `GET /health` — Service health check
- `POST /auth/register`, `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, `GET /auth/google`, `POST /auth/forgot-password`, `POST /auth/reset-password`
- `GET /users/profile`, `PATCH /users/profile`
- `POST /businesses`, `GET /businesses/current`, `PATCH /businesses/current`
- `GET /onboarding`, `PUT /onboarding`, `POST /onboarding/complete`
- `GET /shipments`, `POST /shipments`, `GET /shipments/:id`
- `GET /ndr`, `POST /ndr`
- `GET /customers`, `POST /customers`
- `GET /conversations`, `POST /conversations/:id/messages`, `PATCH /conversations/:id/status`
- `GET /recovery`, `POST /recovery`
- `GET /analytics/summary`
- `GET /integrations`, `POST /integrations`, `POST /integrations/webhooks/:provider`
- `GET /notifications`, `PATCH /notifications/:id/read`
- `GET /audit`
- `POST /support`
