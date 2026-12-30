import { randomUUID } from 'node:crypto';
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { ApiErrorCode, ApiErrorResponse } from '@scanorder/contracts';
import type { Response } from 'express';
import { JsonLogger, safeMessage } from '../telemetry/logger.js';
import { REQUEST_ID_PATTERN, type RequestWithId } from './request-id.middleware.js';

const INTERNAL_ERROR_MESSAGE = '服务暂时不可用，请稍后再试';
const VALIDATION_ERROR_MESSAGE = '请求参数校验失败';

const KNOWN_ERROR_CODES = new Set<ApiErrorCode>([
  'VALIDATION_ERROR',
  'BAD_REQUEST',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'PAYLOAD_TOO_LARGE',
  'TOO_MANY_REQUESTS',
  'INTERNAL_ERROR',
]);

function isApiErrorCode(value: unknown): value is ApiErrorCode {
  return typeof value === 'string' && KNOWN_ERROR_CODES.has(value as ApiErrorCode);
}

function statusToCode(statusCode: number): ApiErrorCode {
  switch (statusCode) {
    case HttpStatus.BAD_REQUEST:
      return 'BAD_REQUEST';
    case HttpStatus.UNAUTHORIZED:
      return 'UNAUTHORIZED';
    case HttpStatus.FORBIDDEN:
      return 'FORBIDDEN';
    case HttpStatus.NOT_FOUND:
      return 'NOT_FOUND';
    case HttpStatus.CONFLICT:
      return 'CONFLICT';
    case HttpStatus.PAYLOAD_TOO_LARGE:
      return 'PAYLOAD_TOO_LARGE';
    case HttpStatus.TOO_MANY_REQUESTS:
      return 'TOO_MANY_REQUESTS';
    default:
      return statusCode >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST';
  }
}

function extractRequestId(request: RequestWithId, response: Response): string {
  if (typeof request.requestId === 'string' && REQUEST_ID_PATTERN.test(request.requestId)) {
    return request.requestId;
  }
  const headerValue = response.getHeader('x-request-id');
  if (typeof headerValue === 'string' && REQUEST_ID_PATTERN.test(headerValue)) {
    return headerValue;
  }
  return randomUUID();
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

interface NormalizedError {
  statusCode: number;
  code: ApiErrorCode;
  message: string;
  details?: string[];
}

function normalizeHttpException(exception: HttpException): NormalizedError {
  const statusCode = exception.getStatus();
  if (statusCode >= 500) {
    return {
      statusCode,
      code: 'INTERNAL_ERROR',
      message: INTERNAL_ERROR_MESSAGE,
    };
  }
  const raw = exception.getResponse();
  if (typeof raw === 'object' && raw !== null) {
    const record = raw as Record<string, unknown>;
    if (Array.isArray(record.message)) {
      const details = stringList(record.message);
      const code = isApiErrorCode(record.code) ? record.code : 'VALIDATION_ERROR';
      return {
        statusCode,
        code,
        message: details.length === 1 ? details[0]! : VALIDATION_ERROR_MESSAGE,
        ...(details.length > 0 ? { details } : {}),
      };
    }
    const message =
      typeof record.message === 'string' && record.message.trim().length > 0
        ? record.message
        : exception.message || '请求失败';
    const explicitCode = isApiErrorCode(record.code) ? record.code : undefined;
    const code =
      explicitCode ??
      (statusCode === HttpStatus.BAD_REQUEST && /uuid/i.test(message)
        ? 'VALIDATION_ERROR'
        : statusToCode(statusCode));
    const details = stringList(record.details);
    return {
      statusCode,
      code,
      message,
      ...(details.length > 0 ? { details } : {}),
    };
  }
  const message = typeof raw === 'string' && raw.trim().length > 0 ? raw : exception.message;
  const code =
    statusCode === HttpStatus.BAD_REQUEST && /uuid/i.test(message)
      ? 'VALIDATION_ERROR'
      : statusToCode(statusCode);
  return { statusCode, code, message: message || '请求失败' };
}

function normalizeException(exception: unknown): NormalizedError {
  if (exception instanceof HttpException) {
    return normalizeHttpException(exception);
  }
  if (typeof exception === 'object' && exception !== null) {
    const record = exception as { name?: unknown; code?: unknown };
    if (record.code === 'LIMIT_FILE_SIZE') {
      return {
        statusCode: HttpStatus.PAYLOAD_TOO_LARGE,
        code: 'PAYLOAD_TOO_LARGE',
        message: '上传文件超过大小限制',
      };
    }
    if (record.name === 'MulterError') {
      return {
        statusCode: HttpStatus.BAD_REQUEST,
        code: 'BAD_REQUEST',
        message: '上传表单超出限制',
      };
    }
  }
  return {
    statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
    code: 'INTERNAL_ERROR',
    message: INTERNAL_ERROR_MESSAGE,
  };
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new JsonLogger('异常');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<RequestWithId>();
    const response = http.getResponse<Response>();
    const requestId = extractRequestId(request, response);
    const normalized = normalizeException(exception);

    if (normalized.statusCode >= 500) {
      this.logger.event('error', safeMessage(exception), {
        requestId,
        method: request.method,
        route: request.path,
        statusCode: normalized.statusCode,
        code: normalized.code,
      });
    }

    if (response.headersSent) return;
    response.setHeader('x-request-id', requestId);

    const body: ApiErrorResponse = {
      statusCode: normalized.statusCode,
      code: normalized.code,
      message: normalized.message,
      ...(normalized.details ? { details: normalized.details } : {}),
      requestId,
      timestamp: new Date().toISOString(),
    };
    response.status(normalized.statusCode).json(body);
  }
}
