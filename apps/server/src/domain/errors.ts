import { HTTP_ERROR_CODES, type ErrorDetail, type HttpErrorCode } from '@domino/protocol';

const HTTP_STATUS_BY_CODE: Record<HttpErrorCode, number> = {
  [HTTP_ERROR_CODES.INVALID_INPUT]: 400,
  [HTTP_ERROR_CODES.BAD_PASSWORD]: 403,
  [HTTP_ERROR_CODES.ROOM_NOT_FOUND]: 404,
  [HTTP_ERROR_CODES.MODE_NOT_FOUND]: 404,
  [HTTP_ERROR_CODES.ROOM_FULL]: 409,
  [HTTP_ERROR_CODES.GAME_ALREADY_STARTED]: 409,
  [HTTP_ERROR_CODES.NICKNAME_TAKEN]: 409,
  [HTTP_ERROR_CODES.LEGACY_GAME_UNSUPPORTED]: 409,
  [HTTP_ERROR_CODES.INVALID_OPTIONS]: 422,
  [HTTP_ERROR_CODES.RATE_LIMITED]: 429,
};

/** Domain and HTTP error carrying a protocol `HttpErrorCode`, HTTP status code, and optional details. */
export class AppError extends Error {
  readonly code: HttpErrorCode;
  readonly statusCode: number;
  readonly retryAfterSeconds?: number;
  readonly details?: ErrorDetail[];

  constructor(
    code: HttpErrorCode,
    message: string,
    retryAfterSeconds?: number,
    details?: ErrorDetail[],
  ) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = HTTP_STATUS_BY_CODE[code];
    this.retryAfterSeconds = retryAfterSeconds;
    this.details = details;
  }
}
