/**
 * Browser-facing hardening for the cloud editions (threat model T11,
 * 2026-12-11). The desktop edition loads the app from file:// in Electron and
 * gets none of this.
 *
 * The CSP matches what the built app loads: its own module scripts (Vite emits
 * no inline script), Google Fonts, inline style attributes (the app styles
 * inline), images from client logos and avatars (https or data:), and API
 * calls to its own origin. Nothing may frame it.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function createSecurityHeadersMiddleware({ https = false } = {}) {
  return function securityHeaders(_req, res, next) {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    // Only over https: a browser ignores it on http, and it would pin a
    // localhost rig to https if it ever saw one
    if (https) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  };
}

module.exports = { createSecurityHeadersMiddleware, CSP };
