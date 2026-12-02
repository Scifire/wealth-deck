/**
 * Errors returned by the API carry a stable machine-readable `code`
 * (translated by the frontend) and an English fallback `error` message.
 */
export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function sendError(res, status, code, message) {
  return res.status(status).json({ error: message, code });
}
