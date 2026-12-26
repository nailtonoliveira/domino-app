import { HTTP_ERROR_CODES, type HttpErrorCode } from '@domino/protocol';

const HTTP_STATUS_BY_CODE: Record<HttpErrorCode, number> = {
  [HTTP_ERROR_CODES.INVALID_INPUT]: 400,
  [HTTP_ERROR_CODES.BAD_PASSWORD]: 403,
  [HTTP_ERROR_CODES.ROOM_NOT_FOUND]: 404,
  [HTTP_ERROR_CODES.ROOM_FULL]: 409,
  [HTTP_ERROR_CODES.GAME_ALREADY_STARTED]: 409,
  [HTTP_ERROR_CODES.NICKNAME_TAKEN]: 409,
  [HTTP_ERROR_CODES.RATE_LIMITED]: 429,
};

/** Domain and HTTP error carrying a protocol `HttpErrorCode` and HTTP status code. */
export class AppError extends Error {
  readonly code: HttpErrorCode;
  readonly statusCode: number;
  readonly retryAfterSeconds?: number;

  constructor(code: HttpErrorCode, message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = HTTP_STATUS_BY_CODE[code];
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
