/**
 * Every normalized error code the API can return. This is the vocabulary
 * consumers integrate against - it never leaks a courier's own error codes.
 */
export const ErrorCode = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNSUPPORTED_COURIER: 'UNSUPPORTED_COURIER',
  ORDER_NOT_FOUND: 'ORDER_NOT_FOUND',
  BATCH_NOT_FOUND: 'BATCH_NOT_FOUND',
  DUPLICATE_ORDER: 'DUPLICATE_ORDER',
  ORDER_NOT_CANCELLABLE: 'ORDER_NOT_CANCELLABLE',

  // Courier interaction failures, normalized across every adapter.
  COURIER_REJECTED_REQUEST: 'COURIER_REJECTED_REQUEST', // courier 4xx - bad payload, invalid pincode, etc.
  COURIER_AUTH_FAILED: 'COURIER_AUTH_FAILED', // auth/re-auth with the courier failed
  COURIER_UNAVAILABLE: 'COURIER_UNAVAILABLE', // 5xx / timeout / network error, retries exhausted
  COURIER_RESPONSE_INVALID: 'COURIER_RESPONSE_INVALID', // 2xx but the payload didn't match what we expect

  ROUTE_NOT_FOUND: 'ROUTE_NOT_FOUND',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];
