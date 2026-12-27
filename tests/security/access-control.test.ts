import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';

describe('Security & Access Control', () => {
  const app = createApp();

  it('blocks unauthenticated access to protected shipments endpoint', async () => {
    const res = await request(app).get('/api/v1/shipments');
    expect(res.status).toBe(401);
  });

  it('blocks unauthenticated access to audit logs', async () => {
    const res = await request(app).get('/api/v1/audit');
    expect(res.status).toBe(401);
  });

  it('returns 501 for Google OAuth when env credentials are not configured', async () => {
    const res = await request(app).get('/api/v1/auth/google');
    expect([501, 302]).toContain(res.status);
  });

  it('blocks unauthenticated access to support endpoint', async () => {
    const res = await request(app).post('/api/v1/support').send({ email: 'not-an-email' });
    expect(res.status).toBe(401);
  });
});
