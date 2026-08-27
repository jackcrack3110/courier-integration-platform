import axios, { AxiosInstance, AxiosResponse } from 'axios';
import { UrbaneBoltConfig } from '../../config/couriers.config';
import { CourierError } from '../../lib/errors/AppError';
import { ErrorCode } from '../../lib/errors/errorCodes';
import { createHttpClient, isRetryableHttpError, isUnauthorizedHttpError } from '../../lib/httpClient';
import { Logger } from '../../lib/logger';
import { retryWithBackoff } from '../../lib/retry';
import {
  UrbaneBoltAuthRequest,
  UrbaneBoltAuthResponse,
  UrbaneBoltCancelResponse,
  UrbaneBoltErrorResponse,
  UrbaneBoltManifestItem,
  UrbaneBoltManifestResponse,
  UrbaneBoltTrackingResponse,
} from './types';

const COURIER_NAME = 'urbanebolt';

/**
 * Thin wrapper over UrbaneBolt's UAT REST API. Owns everything about talking
 * to UrbaneBolt that isn't domain logic: token caching, re-auth-and-retry on
 * 401, exponential backoff on 5xx/timeout/network errors, and normalizing
 * every failure into a `CourierError` so callers never see an AxiosError.
 */
export class UrbaneBoltClient {
  private readonly http: AxiosInstance;
  private token: string | null = null;
  private tokenExpiresAt: number | null = null;

  constructor(
    private readonly config: UrbaneBoltConfig,
    private readonly logger: Logger,
  ) {
    this.http = createHttpClient(config.baseUrl, config.timeoutMs);
  }

  async createManifest(items: UrbaneBoltManifestItem[]): Promise<UrbaneBoltManifestResponse> {
    const response = await this.authenticatedRequest((token) =>
      this.http.post<UrbaneBoltManifestResponse>('/services/manifest/', items, {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    return response.data;
  }

  async track(awb: string): Promise<UrbaneBoltTrackingResponse> {
    const response = await this.authenticatedRequest((token) =>
      this.http.get<UrbaneBoltTrackingResponse>('/services/tracking-pub/', {
        params: { awb },
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    return response.data;
  }

  async cancel(awb: string): Promise<UrbaneBoltCancelResponse> {
    const response = await this.authenticatedRequest((token) =>
      this.http.post<UrbaneBoltCancelResponse>(
        '/services/cancel/',
        { awbs: awb },
        { headers: { Authorization: `Bearer ${token}` } },
      ),
    );
    return response.data;
  }

  private async authenticate(): Promise<string> {
    const body: UrbaneBoltAuthRequest = {
      username: this.config.username,
      password: this.config.password,
    };
    const response = await this.http.post<UrbaneBoltAuthResponse>('/auth/getToken/', body);
    const token = response.data?.token;
    if (!token) {
      throw new CourierError(
        502,
        ErrorCode.COURIER_AUTH_FAILED,
        'UrbaneBolt authentication succeeded but returned no token',
        COURIER_NAME,
      );
    }
    this.token = token;
    this.tokenExpiresAt = response.data.expiresIn
      ? Date.now() + response.data.expiresIn * 1000 - 5_000 // refresh 5s early
      : null; // unknown expiry: keep using it until a request comes back 401
    return token;
  }

  private async getCachedOrFreshToken(): Promise<string> {
    if (this.token && (this.tokenExpiresAt === null || Date.now() < this.tokenExpiresAt)) {
      return this.token;
    }
    return this.authenticate();
  }

  private invalidateToken(): void {
    this.token = null;
    this.tokenExpiresAt = null;
  }

  /**
   * Runs one logical call against UrbaneBolt: attach the cached/fresh token,
   * and on a 401 invalidate it, re-authenticate exactly once, and retry the
   * call. Wrapped by `retryWithBackoff` so 5xx/timeout/network failures are
   * additionally retried with exponential backoff, per COURIER_RETRY_*.
   */
  private async authenticatedRequest<T>(
    call: (token: string) => Promise<AxiosResponse<T>>,
  ): Promise<AxiosResponse<T>> {
    const attempt = async (): Promise<AxiosResponse<T>> => {
      const token = await this.getCachedOrFreshToken();
      try {
        return await call(token);
      } catch (error) {
        if (!isUnauthorizedHttpError(error)) throw error;
        this.logger.warn({ courierPartner: COURIER_NAME }, 'UrbaneBolt token rejected, re-authenticating');
        this.invalidateToken();
        const freshToken = await this.authenticate();
        return call(freshToken);
      }
    };

    try {
      return await retryWithBackoff(attempt, {
        maxAttempts: this.config.retry.maxAttempts,
        baseDelayMs: this.config.retry.baseDelayMs,
        maxDelayMs: this.config.retry.maxDelayMs,
        isRetryable: isRetryableHttpError,
        onRetry: (error, attemptNumber, delayMs) => {
          this.logger.warn(
            { courierPartner: COURIER_NAME, attempt: attemptNumber, delayMs: Math.round(delayMs) },
            'Retrying UrbaneBolt request after a transient failure',
          );
        },
      });
    } catch (error) {
      throw this.normalizeError(error);
    }
  }

  private normalizeError(error: unknown): CourierError {
    if (error instanceof CourierError) return error;

    if (isUnauthorizedHttpError(error)) {
      return new CourierError(
        502,
        ErrorCode.COURIER_AUTH_FAILED,
        'UrbaneBolt rejected our credentials after re-authenticating',
        COURIER_NAME,
        error,
      );
    }

    if (axios.isAxiosError(error)) {
      if (!error.response) {
        return new CourierError(
          502,
          ErrorCode.COURIER_UNAVAILABLE,
          `UrbaneBolt is unreachable: ${error.message}`,
          COURIER_NAME,
          error,
        );
      }
      const raw = { request: this.parseRequestBody(error.config?.data), response: error.response.data };

      if (error.response.status >= 500) {
        return new CourierError(
          502,
          ErrorCode.COURIER_UNAVAILABLE,
          `UrbaneBolt returned a server error (HTTP ${error.response.status})`,
          COURIER_NAME,
          error,
          raw,
        );
      }
      const body = error.response.data as UrbaneBoltErrorResponse | undefined;
      const message =
        body?.message ?? body?.error ?? `UrbaneBolt rejected the request (HTTP ${error.response.status})`;
      return new CourierError(422, ErrorCode.COURIER_REJECTED_REQUEST, message, COURIER_NAME, error, raw);
    }

    return new CourierError(
      502,
      ErrorCode.COURIER_UNAVAILABLE,
      'Unexpected error calling UrbaneBolt',
      COURIER_NAME,
      error,
    );
  }

  /** axios stores the outgoing body pre-serialized on config.data; parse it back to JSON for storage, falling back to the raw string if it isn't JSON. */
  private parseRequestBody(data: unknown): unknown {
    if (typeof data !== 'string') return data;
    try {
      return JSON.parse(data);
    } catch {
      return data;
    }
  }
}
