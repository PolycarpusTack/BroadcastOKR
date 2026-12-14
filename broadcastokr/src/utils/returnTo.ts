/**
 * Keep the page someone asked for through SSO sign-in (r1-findings #41).
 *
 * The app routes by hash, and a hash never reaches the server: whoever opens
 * `…/#/goals` without a session goes out to the IdP and comes back from the
 * callback on `/`, which the router sends to the dashboard. So the hash is kept
 * in sessionStorage — same tab, survives the round trip — just before the
 * sign-in redirect, and put back once the session resolves, before any route
 * renders.
 *
 * Only an in-app hash is ever restored (setting `location.hash` cannot leave
 * the page, so this is no open redirect), and only for a while: an abandoned
 * sign-in must not send a later visit in the same tab somewhere unexpected.
 */
const KEY = 'brokr.returnTo';
export const RETURN_TO_TTL_MS = 10 * 60 * 1000;

// `#/` followed by a route path and an optional query; no `//`, no scheme, bounded
const APP_HASH = /^#\/(?!\/)[A-Za-z0-9\-._~/%]*(\?[A-Za-z0-9\-._~%=&+]*)?$/;
const MAX_LENGTH = 512;

/** A hash worth coming back to: an app route other than the bare root or the default page. */
export function isReturnableHash(hash: string): boolean {
  return hash.length <= MAX_LENGTH && APP_HASH.test(hash) && hash !== '#/' && hash !== '#/dashboard';
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null; // storage disabled: sign-in still works, it just lands on the dashboard
  }
}

/** Call right before leaving for the IdP. */
export function rememberReturnTo(hash: string, now: number = Date.now()): void {
  const s = storage();
  if (!s) return;
  try {
    if (isReturnableHash(hash)) s.setItem(KEY, JSON.stringify({ hash, at: now }));
    else s.removeItem(KEY);
  } catch { /* quota or privacy mode: not worth failing sign-in over */ }
}

/** Call once the session is known; returns the hash to go back to, at most once. */
export function takeReturnTo(now: number = Date.now()): string | null {
  const s = storage();
  if (!s) return null;
  let raw: string | null = null;
  try {
    raw = s.getItem(KEY);
    s.removeItem(KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const { hash, at } = JSON.parse(raw) as { hash?: unknown; at?: unknown };
    if (typeof hash !== 'string' || typeof at !== 'number') return null;
    if (now - at < 0 || now - at > RETURN_TO_TTL_MS) return null;
    return isReturnableHash(hash) ? hash : null;
  } catch {
    return null;
  }
}
