import crypto from 'crypto';
import bcrypt from 'bcryptjs';

export const hashPassword = (plain: string) => bcrypt.hash(plain, 12);
export const verifyPassword = (plain: string, hash: string) => bcrypt.compare(plain, hash);
export const generateOpaqueToken = (bytes = 32) => crypto.randomBytes(bytes).toString('hex');
export const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return '••••';
  const last4 = digits.slice(-4);
  return `+${digits.slice(0, Math.max(0, digits.length - 10))} ••••• •${last4}`.replace(/^\+\s/, '');
}

export function verifyHmacSignature(payload: string, signatureHeader: string | undefined, secret: string): boolean {
  if (!secret || !signatureHeader) return false;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const provided = signatureHeader.replace(/^sha256=/, '');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(provided, 'hex'));
  } catch {
    return false;
  }
}
