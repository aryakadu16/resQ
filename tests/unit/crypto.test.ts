import { describe, expect, it } from 'vitest';
import crypto from 'crypto';
import { hashPassword, verifyPassword, maskPhone, verifyHmacSignature } from '../../src/utils/crypto';

describe('crypto utils', () => {
  it('hashes and verifies passwords', async () => {
    const hash = await hashPassword('StrongPass@123');
    expect(hash).not.toBe('StrongPass@123');
    expect(await verifyPassword('StrongPass@123', hash)).toBe(true);
    expect(await verifyPassword('WrongPass@123', hash)).toBe(false);
  });

  it('masks customer phone numbers', () => {
    expect(maskPhone('+919876544120')).toContain('4120');
    expect(maskPhone('+919876544120')).not.toContain('987654');
  });

  it('verifies valid HMAC webhook signatures and rejects tampered ones', () => {
    const secret = 'test-webhook-secret';
    const payload = JSON.stringify({ eventId: 'evt_1' });
    const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(payload).digest('hex');
    expect(verifyHmacSignature(payload, sig, secret)).toBe(true);
    expect(verifyHmacSignature(payload + 'x', sig, secret)).toBe(false);
  });
});
