/**
 * Who may sign in to a cloud instance (threat model T4, 2026-12-11).
 *
 * Without a policy, any account the IdP accepts becomes a member, and on a new
 * instance the first one becomes owner. `BRIDGE_OIDC_ALLOWED_DOMAINS` narrows
 * that to e-mail domains: a comma-separated list, matched exactly and without
 * case (`vrt.be` admits `ann@vrt.be` and `ann@VRT.BE`, not `ann@news.vrt.be` —
 * list a subdomain to admit it). Empty or unset keeps the old behaviour, with a
 * startup warning in cloud modes.
 *
 * The check runs on every sign-in, returning users included, so narrowing the
 * list locks out people who already have a row. An e-mail the IdP marks
 * `email_verified: false` is refused: an address the user typed in proves
 * nothing about the domain.
 */

const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Parse the env value. A malformed entry throws: the bridge must not start on a policy it misread. */
function parseAllowedDomains(raw) {
  if (!raw || !raw.trim()) return [];
  const domains = raw.split(',').map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
  const bad = domains.filter((d) => !DOMAIN.test(d));
  if (bad.length) throw new Error(`BRIDGE_OIDC_ALLOWED_DOMAINS: not a domain: ${bad.join(', ')}`);
  return [...new Set(domains)];
}

function domainOf(email) {
  if (typeof email !== 'string') return null;
  const at = email.lastIndexOf('@');
  if (at < 1 || at === email.length - 1) return null;
  return email.slice(at + 1).trim().toLowerCase();
}

/**
 * `{ ok: true }`, or `{ ok: false, reason }` with reason one of
 * `no_email` | `email_unverified` | `domain_not_allowed`.
 */
function checkSignIn(allowedDomains, claims) {
  if (!allowedDomains.length) return { ok: true };
  const domain = domainOf(claims?.email);
  if (!domain) return { ok: false, reason: 'no_email' };
  if (claims.email_verified === false) return { ok: false, reason: 'email_unverified' };
  if (!allowedDomains.includes(domain)) return { ok: false, reason: 'domain_not_allowed' };
  return { ok: true };
}

/**
 * At startup: end the sessions of users the policy no longer admits. The list
 * only changes with the instance env, so this plus the per-sign-in check covers
 * every change. Returns the number of sessions removed.
 */
function endSessionsOutsidePolicy(db, allowedDomains) {
  if (!allowedDomains.length) return 0;
  const rows = db.prepare('SELECT s.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id').all();
  const outside = rows.filter((r) => !allowedDomains.includes(domainOf(r.email)));
  const del = db.prepare('DELETE FROM sessions WHERE id = ?');
  db.transaction(() => { for (const r of outside) del.run(r.id); })();
  return outside.length;
}

module.exports = { parseAllowedDomains, checkSignIn, endSessionsOutsidePolicy, domainOf };
