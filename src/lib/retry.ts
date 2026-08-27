export interface RetryOptions {
  /** Total attempts, including the first one. */
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  isRetryable: (error: unknown) => boolean;
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Exponential backoff with full jitter, capped at `maxDelayMs`. Generic over
 * the retryable-error predicate so the same helper works for courier HTTP
 * calls, queue jobs, or anything else that fails transiently.
 */
export async function retryWithBackoff<T>(fn: () => Promise<T>, options: RetryOptions): Promise<T> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= options.maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      const isLastAttempt = attempt >= options.maxAttempts;
      if (isLastAttempt || !options.isRetryable(error)) {
        throw error;
      }
      const exponentialDelay = Math.min(options.baseDelayMs * 2 ** (attempt - 1), options.maxDelayMs);
      const jitteredDelay = exponentialDelay * (0.5 + Math.random() * 0.5);
      options.onRetry?.(error, attempt, jitteredDelay);
      await sleep(jitteredDelay);
    }
  }

  // Unreachable: the loop always returns or throws. Satisfies the compiler.
  throw lastError;
}
