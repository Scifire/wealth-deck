/**
 * Server logging (#50). Everything goes to stdout/stderr, so `docker logs` shows it
 * and Docker takes care of rotation. No log files, no database table.
 *
 *  - LOG_LEVEL: debug | info | warn | error | silent (default: info)
 *  - LOG_FORMAT: text | json (default: text)
 *
 * Never log request bodies, portfolio data, passwords, cookies, tokens or keys.
 * As a safety net, fields whose name looks like a secret are replaced by
 * "[redacted]" (see SECRET_FIELD_RE).
 */

export const LOG_LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
export const LOG_FORMATS = ['text', 'json'];

export const SECRET_FIELD_RE = /pass(word)?|secret|token|api_?key|cookie|authorization|nonce|verifier|recovery_?codes?|^code$|^state$/i;
const REDACTED = '[redacted]';

function redact(value, depth = 0) {
  if (value instanceof Error) return value;
  if (Array.isArray(value)) return depth > 4 ? '[…]' : value.map(v => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    if (depth > 4) return '[…]';
    const out = {};
    for (const [key, v] of Object.entries(value)) {
      out[key] = SECRET_FIELD_RE.test(key) ? REDACTED : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

function textValue(value) {
  if (value instanceof Error) return textValue(value.message);
  const str = typeof value === 'string' ? value : JSON.stringify(value);
  return str !== undefined && /^[^\s"=]+$/.test(str) ? str : JSON.stringify(str ?? String(value));
}

function serializeError(err) {
  return { name: err.name, message: err.message, stack: err.stack };
}

/** Normalizes LOG_LEVEL / LOG_FORMAT and reports values it had to ignore. */
export function readLogConfig(env = process.env) {
  const problems = [];
  const rawLevel = String(env.LOG_LEVEL ?? '').trim().toLowerCase();
  const rawFormat = String(env.LOG_FORMAT ?? '').trim().toLowerCase();
  // Tests run quietly unless LOG_LEVEL is set explicitly.
  let level = rawLevel || (env.VITEST ? 'silent' : 'info');
  let format = rawFormat || 'text';
  if (!(level in LOG_LEVELS)) {
    problems.push(`LOG_LEVEL "${env.LOG_LEVEL}" is not one of ${Object.keys(LOG_LEVELS).join(', ')}; using info.`);
    level = 'info';
  }
  if (!LOG_FORMATS.includes(format)) {
    problems.push(`LOG_FORMAT "${env.LOG_FORMAT}" is not one of ${LOG_FORMATS.join(', ')}; using text.`);
    format = 'text';
  }
  return { level, format, problems };
}

/**
 * @param {object} [options]
 * @param {string} [options.level]  minimum level that is written
 * @param {string} [options.format] text or json
 * @param {object} [options.fields] fields added to every line (see child())
 * @param {Function} [options.now]  clock, for tests
 * @param {object} [options.sink]   { out(line), err(line) }; default console.log / console.warn / console.error
 */
export function createLogger({ level = 'info', format = 'text', fields = {}, now = () => new Date(), sink } = {}) {
  const min = LOG_LEVELS[level] ?? LOG_LEVELS.info;
  const write = sink ?? {
    debug: line => console.log(line),
    info: line => console.log(line),
    warn: line => console.warn(line),
    error: line => console.error(line)
  };

  function log(lvl, msg, extra) {
    if (LOG_LEVELS[lvl] < min) return;
    const data = redact({ ...fields, ...(extra || {}) });
    const time = now().toISOString();
    let line;
    if (format === 'json') {
      const entry = { time, level: lvl, msg };
      for (const [key, value] of Object.entries(data)) {
        if (value === undefined) continue;
        entry[key] = value instanceof Error ? serializeError(value) : value;
      }
      line = JSON.stringify(entry);
    } else {
      const parts = [time, lvl.toUpperCase().padEnd(5), msg];
      let stack = '';
      for (const [key, value] of Object.entries(data)) {
        if (value === undefined) continue;
        parts.push(`${key}=${textValue(value)}`);
        if (value instanceof Error && value.stack && LOG_LEVELS[lvl] >= LOG_LEVELS.error) {
          stack = `\n${value.stack}`;
        }
      }
      line = parts.join(' ') + stack;
    }
    (write[lvl] ?? write.info)(line);
  }

  return {
    level,
    format,
    debug: (msg, extra) => log('debug', msg, extra),
    info: (msg, extra) => log('info', msg, extra),
    warn: (msg, extra) => log('warn', msg, extra),
    error: (msg, extra) => log('error', msg, extra),
    /** A logger that adds `extra` to every line. */
    child: (extra) => createLogger({ level, format, fields: { ...fields, ...extra }, now, sink: write })
  };
}

const config = readLogConfig();
/** The process-wide logger, configured from LOG_LEVEL and LOG_FORMAT. */
export const logger = createLogger(config);
for (const problem of config.problems) logger.warn(problem);

/**
 * Security-relevant event (login, lockout, account or data deletion, admin action).
 * Adds the acting user and the client address. req.ip is only the real client when
 * TRUST_PROXY is set correctly behind Traefik (#35).
 */
export function audit(req, level, event, extra = {}) {
  (req.log ?? logger)[level](`audit ${event}`, { userId: req.user?.id, ...extra, ip: req.ip });
}
