const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

// Threat model 2026-12-11, round 2. T5: cockpit reads that name every tenant's
// database host/user, agents and usage were open to any signed-in role. T7: the
// rate limiter gave every distinct cookie value its own bucket, so a caller who
// invented a cookie per request was never throttled.

process.env.BRIDGE_RATE_LIMIT = '3';
process.env.BRIDGE_RATE_WINDOW_MS = '60000';
const { createRbacMiddleware } = require('../middleware/rbac.cjs');
const { createRateLimitMiddleware } = require('../middleware/rateLimit.cjs');

const listen = (app) => new Promise((resolve) => {
  const server = app.listen(0, '127.0.0.1', () => resolve(server));
});

describe('T5: cockpit tenant reads are owner-only', () => {
  let server;
  let base;
  before(async () => {
    const app = express();
    app.use((req, _res, next) => { if (req.headers['x-test-role']) req.user = { id: 1, role: req.headers['x-test-role'] }; next(); });
    app.use(createRbacMiddleware({ mode: 'cockpit' }));
    app.get(/.*/, (_req, res) => res.json({ ok: true }));
    server = await listen(app);
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((r) => server.close(r)));
  const get = (p, role) => fetch(`${base}${p}`, { headers: { 'x-test-role': role } });

  for (const p of ['/api/cockpit/tenants', '/api/cockpit/tenants/c1/status', '/api/cockpit/tenants/c1/connections',
    '/api/cockpit/tenants/c1/usage', '/api/cockpit/tenants/c1/agents', '/api/cockpit/usage', '/API/Cockpit/Tenants/']) {
    it(`GET ${p}: manager and member 403, owner 200`, async () => {
      assert.equal((await get(p, 'member')).status, 403);
      assert.equal((await get(p, 'manager')).status, 403);
      assert.equal((await get(p, 'owner')).status, 200);
    });
  }

  it('the fleet board stays readable for every role', async () => {
    assert.equal((await get('/api/cockpit/metrics', 'member')).status, 200);
  });
});

describe('T7: the rate limiter keys on live sessions only', () => {
  let server;
  let base;
  const LIVE = 'a'.repeat(64);
  before(async () => {
    const app = express();
    app.use(createRateLimitMiddleware({ sessionKeyed: true, isLiveSession: (id) => id === LIVE }));
    app.get('/api/goals', (_req, res) => res.json([]));
    server = await listen(app);
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((r) => server.close(r)));
  const hit = (cookie) => fetch(`${base}/api/goals`, { headers: cookie ? { cookie: `brokr_session=${cookie}` } : {} });
  const randomSid = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');

  it('a fresh invented cookie per request shares the IP bucket and is throttled', async () => {
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await hit(i % 2 ? randomSid() : `junk-${i}`)).status);
    assert.deepEqual(statuses, [200, 200, 200, 429, 429]);
  });

  it('a live session keeps its own bucket, so one user cannot throttle the others behind the same IP', async () => {
    assert.equal((await hit(LIVE)).status, 200);
  });
});
