/**
 * In-memory limit for failed password checks (#35), per client IP and per account.
 * The reverse proxy has its own rate limit; this one also holds when the app is
 * reachable directly and cannot be bypassed by spreading attempts over many IPs
 * against one account. State is lost on restart, which is fine for this purpose.
 */
export const LOGIN_LIMITS = {
  windowMs: 15 * 60 * 1000,
  maxPerIp: 20,
  maxPerAccount: 10
};

export function createLoginLimiter({ windowMs, maxPerIp, maxPerAccount } = LOGIN_LIMITS, now = () => Date.now()) {
  const failures = new Map(); // key -> { count, resetAt }

  function entry(key) {
    const current = failures.get(key);
    if (current && current.resetAt > now()) return current;
    if (current) failures.delete(key);
    return null;
  }

  function prune() {
    if (failures.size < 10_000) return;
    for (const [key, value] of failures) if (value.resetAt <= now()) failures.delete(key);
  }

  const ipKey = (ip) => `ip:${ip || 'unknown'}`;
  const accountKey = (account) => `acc:${String(account || '').trim().toLowerCase()}`;

  return {
    /** Seconds until the next attempt is allowed, or 0 when it is allowed now. */
    retryAfter(ip, account) {
      const checks = [[ipKey(ip), maxPerIp]];
      if (account) checks.push([accountKey(account), maxPerAccount]);
      let wait = 0;
      for (const [key, max] of checks) {
        const e = entry(key);
        if (e && e.count >= max) wait = Math.max(wait, Math.ceil((e.resetAt - now()) / 1000));
      }
      return wait;
    },

    recordFailure(ip, account) {
      prune();
      for (const key of account ? [ipKey(ip), accountKey(account)] : [ipKey(ip)]) {
        const e = entry(key);
        if (e) e.count += 1;
        else failures.set(key, { count: 1, resetAt: now() + windowMs });
      }
    },

    /** A successful login clears the account counter (not the IP counter). */
    recordSuccess(account) {
      if (account) failures.delete(accountKey(account));
    }
  };
}
