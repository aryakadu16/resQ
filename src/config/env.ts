import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  API_PREFIX: z.string().default('/api/v1'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  SESSION_SECRET: z.string().min(16, 'SESSION_SECRET must be at least 16 characters').default('dev-only-change-me-in-production-32ch'),
  SESSION_TTL_HOURS: z.coerce.number().positive().default(24),
  COOKIE_SECURE: z.coerce.boolean().default(true),
  COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('none'),
  CORS_ALLOWED_ORIGINS: z.string().default('http://localhost:3000,http://localhost:5173'),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(900000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(120),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
  GOOGLE_CLIENT_ID: z.string().optional().default(''),
  GOOGLE_CLIENT_SECRET: z.string().optional().default(''),
  GOOGLE_REDIRECT_URI: z.string().optional().default(''),
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: z.string().optional().default(''),
  WHATSAPP_WEBHOOK_SECRET: z.string().optional().default(''),
  TMS_WEBHOOK_SECRET: z.string().optional().default(''),
  DELLIVERY_TMS_BASE_URL: z.string().url().default('https://d2fx6o52qv8n2b.cloudfront.net'),
  DELLIVERY_TMS_API_KEY: z.string().optional().default(''),
  DELLIVERY_TMS_TENANT_ID: z.string().optional().default(''),
  DELLIVERY_TMS_ENABLED: z.coerce.boolean().default(false),
  DELLIVERY_TMS_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
  RESEND_API_KEY: z.string().optional().default(''),
  INVITATION_FROM_EMAIL: z.string().optional().default(''),
  FRONTEND_URL: z.string().url().optional().default('https://aryakadu16.github.io'),
  GEMINI_API_KEY: z.string().optional().default(''),
  GEMINI_MODEL: z.string().optional().default('gemini-3.5-flash-lite'),
  PHONE_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'PHONE_ENCRYPTION_KEY must be a 64-character hex string (32 bytes).')
    .optional(),
  ENABLE_EVAL_ENDPOINTS: z.coerce.boolean().default(false),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  if (process.env.NODE_ENV !== 'test') {
    process.exit(1);
  }
}

export const env = parsed.success
  ? parsed.data
  : envSchema.parse({ DATABASE_URL: 'postgresql://localhost:5432/resq_test', ...process.env });

export const allowedOrigins = env.CORS_ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean);