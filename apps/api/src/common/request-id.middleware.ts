import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export const REQUEST_ID_PATTERN = /^[a-z0-9_-]{1,64}$/i;

export interface RequestWithId extends Request {
  requestId?: string;
}

export function resolveRequestId(supplied: unknown): string {
  return typeof supplied === 'string' && REQUEST_ID_PATTERN.test(supplied)
    ? supplied
    : randomUUID();
}

export function requestIdMiddleware(
  request: RequestWithId,
  response: Response,
  next: NextFunction,
): void {
  const existing = request.requestId;
  const requestId =
    typeof existing === 'string' && REQUEST_ID_PATTERN.test(existing)
      ? existing
      : resolveRequestId(request.headers['x-request-id']);
  request.requestId = requestId;
  response.setHeader('x-request-id', requestId);
  next();
}
