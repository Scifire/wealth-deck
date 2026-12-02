/**
 * Request logging (#50). Attaches the app's logger as req.log and writes one line
 * per API request: method, path without query string, status, duration and user id.
 * The query string is dropped on purpose: the OIDC callback carries the
 * authorization code and state there. Bodies are never logged.
 * Static files are not logged; the health check only at debug level.
 */
export function requestLogger(log) {
  return (req, res, next) => {
    req.log = log;
    if (!req.path.startsWith('/api/')) return next();
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number((process.hrtime.bigint() - start) / 1_000_000n);
      const path = req.originalUrl.split('?')[0];
      const level = res.statusCode >= 500 ? 'error' : path === '/api/health' ? 'debug' : 'info';
      log[level](`${req.method} ${path} ${res.statusCode}`, { ms, userId: req.user?.id });
    });
    return next();
  };
}
