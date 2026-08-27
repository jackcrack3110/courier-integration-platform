import { NextFunction, Request, Response } from 'express';
import { AppError } from '../../lib/errors/AppError';
import { ErrorCode } from '../../lib/errors/errorCodes';

export interface NormalizedErrorBody {
  error: {
    code: string;
    message: string;
    details?: { field: string; message: string }[];
    request_id?: string;
  };
}

/**
 * The single, normalized error shape used by every endpoint (see README's
 * "Error Handling" section). A courier's own error code/message never
 * reaches this response - by the time an error arrives here it has already
 * been translated into an AppError with one of our ErrorCode values, either
 * by a courier adapter or by validation/lookup logic in a service.
 */
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  const requestId = req.id?.toString();

  if (err instanceof SyntaxError && 'body' in err) {
    // express.json()'s body-parser throws a plain SyntaxError on malformed JSON, before our validation layer ever runs.
    res.status(400).json({
      error: { code: ErrorCode.VALIDATION_ERROR, message: 'Request body is not valid JSON', request_id: requestId },
    } satisfies NormalizedErrorBody);
    return;
  }

  if (err instanceof AppError) {
    const log = err.statusCode >= 500 ? req.log.error.bind(req.log) : req.log.warn.bind(req.log);
    log({ err, code: err.code, statusCode: err.statusCode, courierPartner: err.courierPartner }, err.message);

    const body: NormalizedErrorBody = {
      error: { code: err.code, message: err.message, details: err.details, request_id: requestId },
    };
    res.status(err.statusCode).json(body);
    return;
  }

  req.log.error({ err }, 'Unhandled error');
  const body: NormalizedErrorBody = {
    error: {
      code: ErrorCode.INTERNAL_ERROR,
      message: 'An unexpected error occurred. Please try again or contact support with the request id.',
      request_id: requestId,
    },
  };
  res.status(500).json(body);
}
