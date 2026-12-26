export type AppErrorCode =
  | "UNAUTHENTICATED"
  | "INVALID_CREDENTIALS"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION"
  | "CONFLICT"
  | "INTERNAL";

const STATUS: Record<AppErrorCode, number> = {
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VALIDATION: 400,
  CONFLICT: 409,
  INTERNAL: 500,
};

/** Error de aplicación con código estable y status HTTP asociado. */
export class AppError extends Error {
  readonly status: number;
  constructor(
    public readonly code: AppErrorCode,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
    this.status = STATUS[code];
  }
}

export const forbidden = (msg = "No tenés permiso para realizar esta acción.") =>
  new AppError("FORBIDDEN", msg);
export const notFound = (what = "El recurso") => new AppError("NOT_FOUND", `${what} no existe.`);
export const validation = (msg: string, details?: unknown) =>
  new AppError("VALIDATION", msg, details);
