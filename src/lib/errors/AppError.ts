import { ErrorCode, ErrorCodeValue } from './errorCodes';

export interface FieldError {
  field: string;
  message: string;
}

/**
 * Base of every error the app throws deliberately. The HTTP error middleware
 * knows how to render this into the normalized `{ error: {...} }` shape;
 * anything that isn't an AppError is treated as an unexpected bug and mapped
 * to a generic 500 (see http/middleware/errorHandler.ts).
 */
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: ErrorCodeValue;
  readonly details?: FieldError[];
  /** Set on courier failures so callers/logs can tell which partner misbehaved. */
  readonly courierPartner?: string;

  constructor(
    statusCode: number,
    code: ErrorCodeValue,
    message: string,
    options?: { details?: FieldError[]; courierPartner?: string; cause?: unknown },
  ) {
    super(message, { cause: options?.cause });
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
    this.details = options?.details;
    this.courierPartner = options?.courierPartner;
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: FieldError[]) {
    super(400, ErrorCode.VALIDATION_ERROR, message, { details });
  }
}

export class UnsupportedCourierError extends AppError {
  constructor(courierPartner: string, supported: string[]) {
    super(
      400,
      ErrorCode.UNSUPPORTED_COURIER,
      `Unknown courier_partner "${courierPartner}". Supported couriers: ${supported.join(', ')}.`,
      { details: [{ field: 'courier_partner', message: `must be one of: ${supported.join(', ')}` }] },
    );
  }
}

export class OrderNotFoundError extends AppError {
  constructor(orderId: string) {
    super(404, ErrorCode.ORDER_NOT_FOUND, `No order found with order_id "${orderId}".`);
  }
}

export class BatchNotFoundError extends AppError {
  constructor(batchId: string) {
    super(404, ErrorCode.BATCH_NOT_FOUND, `No batch found with batch_id "${batchId}".`);
  }
}

export class OrderNotCancellableError extends AppError {
  constructor(orderId: string, status: string) {
    super(
      409,
      ErrorCode.ORDER_NOT_CANCELLABLE,
      `Order "${orderId}" cannot be cancelled from its current status "${status}".`,
    );
  }
}

/**
 * Raised by a courier adapter (or the retry wrapper around it) whenever the
 * courier itself is the source of the failure. `code` distinguishes a
 * courier-side rejection (bad input, don't retry) from an outage (retryable,
 * already retried) from an auth failure (already retried once).
 */
export class CourierError extends AppError {
  /** Whatever raw request/response bytes were available at failure time, for persisting to Order.requestPayload/responsePayload. Absent for pure network errors, which never reached the courier. */
  readonly raw?: { request?: unknown; response?: unknown };

  constructor(
    statusCode: number,
    code: ErrorCodeValue,
    message: string,
    courierPartner: string,
    cause?: unknown,
    raw?: { request?: unknown; response?: unknown },
  ) {
    super(statusCode, code, message, { courierPartner, cause });
    this.raw = raw;
  }
}
