import { z } from 'zod';

/**
 * Single source of truth for every environment variable the process reads.
 * Fails fast on boot with a readable error instead of surfacing a confusing
 * failure deep inside an adapter the first time it's called.
 */
const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().min(1, 'REDIS_URL is required'),

  BULK_ORDER_CONCURRENCY: z.coerce.number().int().positive().default(10),

  COURIER_HTTP_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  COURIER_RETRY_MAX_ATTEMPTS: z.coerce.number().int().min(1).default(3),
  COURIER_RETRY_BASE_DELAY_MS: z.coerce.number().int().positive().default(300),
  COURIER_RETRY_MAX_DELAY_MS: z.coerce.number().int().positive().default(5_000),

  URBANEBOLT_BASE_URL: z.string().url().default('https://uat.urbanebolt.in/api/v1'),
  URBANEBOLT_USERNAME: z.string().min(1).default(''),
  URBANEBOLT_PASSWORD: z.string().min(1).default(''),
  URBANEBOLT_CUSTOMER_CODE: z.string().min(1).default(''),

  MOCKCOURIER_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0),
});

function loadEnv() {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    // eslint-disable-next-line no-console
    console.error(`Invalid environment configuration:\n${formatted}`);
    process.exit(1);
  }
  return parsed.data;
}

export const env = loadEnv();
export type Env = typeof env;
