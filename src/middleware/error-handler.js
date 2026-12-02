import { ApiError, sendError } from '../http-errors.js';

/**
 * Last error handler (#50). Malformed or oversized JSON bodies get a normal API
 * error; anything else is logged with its stack and answered with a generic 500,
 * so no internals reach the client.
 */
export function errorHandler() {
  // Express recognizes error handlers by their four parameters.
  return (err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof ApiError) return sendError(res, err.status, err.code, err.message);
    if (err?.type === 'entity.parse.failed') {
      return sendError(res, 400, 'INVALID_JSON', 'The request body is not valid JSON.');
    }
    if (err?.type === 'entity.too.large') {
      return sendError(res, 413, 'PAYLOAD_TOO_LARGE', 'The request body is too large.');
    }
    req.log?.error('Unhandled error', {
      method: req.method,
      path: req.originalUrl.split('?')[0],
      userId: req.user?.id,
      err
    });
    return sendError(res, 500, 'INTERNAL_ERROR', 'Internal server error.');
  };
}
