import { env } from './env';

export interface RetryConfig {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export interface UrbaneBoltConfig {
  baseUrl: string;
  username: string;
  password: string;
  customerCode: string;
  timeoutMs: number;
  retry: RetryConfig;
}

export interface MockCourierConfig {
  failureRate: number;
  timeoutMs: number;
  retry: RetryConfig;
}

const defaultRetry: RetryConfig = {
  maxAttempts: env.COURIER_RETRY_MAX_ATTEMPTS,
  baseDelayMs: env.COURIER_RETRY_BASE_DELAY_MS,
  maxDelayMs: env.COURIER_RETRY_MAX_DELAY_MS,
};

/**
 * All courier configuration lives here, sourced entirely from env (see
 * config/env.ts / .env.example) - never hardcoded. Adding a courier means
 * adding one key here plus one entry in couriers/registry.ts.
 */
export const courierConfig = {
  urbanebolt: {
    baseUrl: env.URBANEBOLT_BASE_URL,
    username: env.URBANEBOLT_USERNAME,
    password: env.URBANEBOLT_PASSWORD,
    customerCode: env.URBANEBOLT_CUSTOMER_CODE,
    timeoutMs: env.COURIER_HTTP_TIMEOUT_MS,
    retry: defaultRetry,
  } as UrbaneBoltConfig,

  mockcourier: {
    failureRate: env.MOCKCOURIER_FAILURE_RATE,
    timeoutMs: env.COURIER_HTTP_TIMEOUT_MS,
    retry: defaultRetry,
  } as MockCourierConfig,
};
