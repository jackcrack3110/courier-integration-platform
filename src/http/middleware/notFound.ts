import { Request, Response } from 'express';
import { ErrorCode } from '../../lib/errors/errorCodes';
import { NormalizedErrorBody } from './errorHandler';

export function notFoundHandler(req: Request, res: Response): void {
  const body: NormalizedErrorBody = {
    error: {
      code: ErrorCode.ROUTE_NOT_FOUND,
      message: `No route matches ${req.method} ${req.path}`,
      request_id: req.id?.toString(),
    },
  };
  res.status(404).json(body);
}
