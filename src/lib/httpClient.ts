import axios, { AxiosError, AxiosInstance } from 'axios';

export function createHttpClient(baseURL: string, timeoutMs: number): AxiosInstance {
  return axios.create({
    baseURL,
    timeout: timeoutMs,
    // Default validateStatus (throw on any non-2xx) is what we want: it lets
    // adapters branch on response.status in a single catch block to tell a
    // retryable outage apart from an auth failure apart from a hard rejection.
  });
}

/**
 * True for network errors, timeouts, and 5xx responses - the class of
 * failures worth retrying. A courier 4xx is a rejection of the request as
 * written and retrying it verbatim would just fail again.
 */
export function isRetryableHttpError(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false;
  const axiosError = error as AxiosError;
  if (!axiosError.response) return true; // network error, DNS failure, timeout
  return axiosError.response.status >= 500;
}

export function isUnauthorizedHttpError(error: unknown): boolean {
  if (axios.isAxiosError(error)) {
    return error.response?.status === 401;
  }
  return false;
}
