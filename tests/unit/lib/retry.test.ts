import { describe, expect, it, vi } from 'vitest';
import { retryWithBackoff } from '../../../src/lib/retry';

describe('retryWithBackoff', () => {
  it('returns the result on first success without retrying', async () => {
    const fn = vi.fn().mockResolvedValue('ok');
    const result = await retryWithBackoff(fn, {
      maxAttempts: 3,
      baseDelayMs: 1,
      maxDelayMs: 5,
      isRetryable: () => true,
    });
    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries a retryable failure until it succeeds', async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce('ok');
    const result = await retryWithBackoff(fn, {
      maxAttempts: 5,
      baseDelayMs: 1,
      maxDelayMs: 2,
      isRetryable: () => true,
    });
    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('stops immediately on a non-retryable error', async () => {
    const error = new Error('fatal');
    const fn = vi.fn().mockRejectedValue(error);
    await expect(
      retryWithBackoff(fn, { maxAttempts: 5, baseDelayMs: 1, maxDelayMs: 2, isRetryable: () => false }),
    ).rejects.toBe(error);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('throws the last error once maxAttempts is exhausted', async () => {
    const error = new Error('always fails');
    const fn = vi.fn().mockRejectedValue(error);
    await expect(
      retryWithBackoff(fn, { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 2, isRetryable: () => true }),
    ).rejects.toBe(error);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('calls onRetry with the 1-indexed attempt number and a delay before each retry', async () => {
    const onRetry = vi.fn();
    const fn = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce('ok');
    await retryWithBackoff(fn, {
      maxAttempts: 3,
      baseDelayMs: 1,
      maxDelayMs: 2,
      isRetryable: () => true,
      onRetry,
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
    const [, attempt, delayMs] = onRetry.mock.calls[0] as [unknown, number, number];
    expect(attempt).toBe(1);
    expect(delayMs).toBeGreaterThanOrEqual(0);
  });
});
