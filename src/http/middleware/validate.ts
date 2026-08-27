import { NextFunction, Request, Response } from 'express';
import { ZodError, ZodSchema } from 'zod';
import { FieldError, ValidationError } from '../../lib/errors/AppError';

function formatZodError(error: ZodError): FieldError[] {
  return error.issues.map((issue) => ({
    field: issue.path.length > 0 ? issue.path.join('.') : '(root)',
    message: issue.message,
  }));
}

/** Validates + replaces req.body with the parsed (defaulted, coerced) DTO so downstream handlers get a typed object, not raw JSON. */
export function validateBody<T extends ZodSchema>(schema: T) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      next(new ValidationError('Request body failed validation', formatZodError(result.error)));
      return;
    }
    req.body = result.data;
    next();
  };
}
