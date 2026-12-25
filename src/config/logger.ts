import pino from 'pino';
import { env } from './env';

export const logger = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      '*.password',
      '*.passwordHash',
      '*.token',
      '*.secret',
      '*.apiKey',
      '*.tms_api_key',
      '*.phone',
      '*.customerPhone',
      '*.address',
      '*.addressLine',
      '*.line1',
      '*.landmark',
    ],
    censor: '[REDACTED]',
  },
});
