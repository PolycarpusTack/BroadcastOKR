/**
 * Outbound calls that carry a credential header (operator token, share token,
 * agent token) — threat model T10, 2026-12-11. Two rules:
 *
 * - The target is https://. Plain http:// is allowed only to a loopback host
 *   (the local rig, tests), where nothing crosses a network.
 * - Redirects are not followed. fetch keeps custom headers on a cross-origin
 *   redirect, so a 3xx from the target (or anything in front of it) would hand
 *   the token to whatever the Location names.
 */

function isLoopback(hostname) {
  const h = hostname.replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h);
}

/** null when `url` may receive a token; otherwise the reason it may not. */
function tokenTargetProblem(url) {
  let target;
  try { target = new URL(url); } catch { return 'not a URL'; }
  if (target.protocol === 'https:') return null;
  if (target.protocol === 'http:' && isLoopback(target.hostname)) return null;
  return 'must be https:// (http:// only to localhost)';
}

async function tokenFetch(url, init = {}) {
  const problem = tokenTargetProblem(url);
  if (problem) throw new Error(`refusing to send a token to ${new URL(url).origin}: ${problem}`);
  const res = await fetch(url, { ...init, redirect: 'manual' });
  if (res.status >= 300 && res.status < 400) {
    throw new Error(`${new URL(url).origin} answered with a ${res.status} redirect; the token is not sent on — use the final URL`);
  }
  return res;
}

module.exports = { tokenFetch, tokenTargetProblem, isLoopback };
