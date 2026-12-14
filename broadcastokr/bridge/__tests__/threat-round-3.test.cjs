const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const { createDB } = require('../db/connection.cjs');
const { runMigrations } = require('../db/migrate.cjs');

// Threat model 2026-12-11, round 3: T9 (SQL and binding changes unaudited),
// T10 (tokens over http:// and across redirects), T11 (no browser hardening
// headers), T12 (a web request chose where the Oracle library loads from).

const listen = (app) => new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
const close = (s) => new Promise((r) => s.close(r));

describe('T10: token-bearing calls', () => {
  const { tokenFetch, tokenTargetProblem } = require('../utils/tokenFetch.cjs');
  const { callTenant, normalizeInstanceUrl } = require('../cockpit/tenantClient.cjs');
  const { postJson } = require('../agentTransport.cjs');
  let redirector;
  let target;
  let seenAtTarget;
  before(async () => {
    seenAtTarget = [];
    target = await listen(express().use((req, res) => { seenAtTarget.push(req.headers); res.json({ ok: true }); }));
    const to = `http://127.0.0.1:${target.address().port}/elsewhere`;
    redirector = http.createServer((req, res) => { res.writeHead(307, { Location: to }); res.end(); });
    await new Promise((r) => redirector.listen(0, '127.0.0.1', r));
  });
  after(async () => { await close(redirector); await close(target); });
  const redirectorUrl = () => `http://127.0.0.1:${redirector.address().port}`;

  it('only https, or http to a loopback host, may receive a token', () => {
    for (const ok of ['https://tenant.example.com', 'http://localhost:3101', 'http://127.0.0.1:9', 'http://[::1]:3001']) {
      assert.equal(tokenTargetProblem(ok), null, ok);
    }
    for (const bad of ['http://tenant.example.com', 'http://10.0.0.5:3001', 'ftp://x', 'not a url']) {
      assert.ok(tokenTargetProblem(bad), bad);
    }
    assert.equal(normalizeInstanceUrl('http://tenant.example.com'), null, 'the cockpit refuses to store it');
    assert.equal(normalizeInstanceUrl('https://tenant.example.com/'), 'https://tenant.example.com');
  });

  it('a plain-http remote target is refused before anything is sent', async () => {
    await assert.rejects(tokenFetch('http://192.0.2.1/api', { headers: { 'X-Operator-Token': 't' } }), /https/);
  });

  it('a redirect is not followed: the operator, share and agent tokens stay home', async () => {
    await assert.rejects(callTenant({ instanceUrl: redirectorUrl(), operatorToken: 'op-secret' }, 'GET', '/api/connections'), /redirect/); // pragma: allowlist secret
    await assert.rejects(postJson(`${redirectorUrl()}/api/agent/ingest`, { results: [] }, { 'X-Agent-Token': 'agent-secret' }), /redirect/); // pragma: allowlist secret
    assert.deepEqual(seenAtTarget, [], 'the redirect target saw nothing');
  });
});

describe('T11: browser hardening headers (cloud editions)', () => {
  const { createSecurityHeadersMiddleware } = require('../middleware/securityHeaders.cjs');
  const headersOf = async (opts) => {
    const s = await listen(express().use(createSecurityHeadersMiddleware(opts)).get('/', (_q, r) => r.send('ok')));
    try { return (await fetch(`http://127.0.0.1:${s.address().port}/`)).headers; } finally { await close(s); }
  };

  it('sets CSP (no framing, own scripts only), nosniff, referrer policy; HSTS only over https', async () => {
    const h = await headersOf({ https: false });
    assert.match(h.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.match(h.get('content-security-policy'), /script-src 'self'(;|$)/);
    assert.equal(h.get('x-frame-options'), 'DENY');
    assert.equal(h.get('x-content-type-options'), 'nosniff');
    assert.equal(h.get('strict-transport-security'), null);
    assert.match((await headersOf({ https: true })).get('strict-transport-security'), /max-age=\d+/);
  });
});

describe('T12: the Oracle client library path', () => {
  const { oracleLibDir } = require('../whatson/core.cjs');
  let saved;
  beforeEach(() => { saved = process.env.ORACLE_CLIENT_DIR; delete process.env.ORACLE_CLIENT_DIR; });
  afterEach(() => { if (saved === undefined) delete process.env.ORACLE_CLIENT_DIR; else process.env.ORACLE_CLIENT_DIR = saved; });

  it("a connection's clientDir counts on desktop and the agent, never on a cloud instance", () => {
    assert.equal(oracleLibDir({ clientDir: 'C:\\oracle\\ic' }), 'C:\\oracle\\ic');
    assert.equal(oracleLibDir({ clientDir: '\\\\attacker\\share' }, { connectionClientDir: false }), undefined);
  });

  it('ORACLE_CLIENT_DIR, set by whoever runs the process, always wins', () => {
    process.env.ORACLE_CLIENT_DIR = '/opt/oracle/ic';
    assert.equal(oracleLibDir({ clientDir: '/tmp/evil' }, { connectionClientDir: false }), '/opt/oracle/ic');
    assert.equal(oracleLibDir({ clientDir: '/tmp/evil' }), '/opt/oracle/ic');
  });

  it('a cloud bridge passes the flag: server.cjs wires connectionClientDir to desktop mode only', () => {
    const src = require('node:fs').readFileSync(path.join(__dirname, '..', 'server.cjs'), 'utf8');
    assert.match(src, /createWhatsonCore\(\{[^}]*connectionClientDir: MODE === 'desktop'/);
  });
});

describe('T9: query and binding changes are audited', () => {
  const { createGoalsRouter } = require('../routes/goals.cjs');
  const { createClientsRouter } = require('../routes/clients.cjs');
  let db;
  let server;
  let base;
  beforeEach(async () => {
    db = createDB(':memory:');
    runMigrations(db, path.join(__dirname, '..', 'migrations'));
    db.prepare("INSERT INTO users (id, name, role, av, color, dept, title) VALUES (1, 'Ann', 'manager', 'A', '#000', '', '')").run();
    // Clients bind only to a connection that exists (400 unknown_connection)
    for (const id of ['c1', 'c2']) {
      db.prepare("INSERT INTO connections (id, name, type, host) VALUES (?, 'PSI', 'oracle', 'db')").run(id);
    }
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: 1, role: 'manager' }; next(); });
    app.use('/api/goals', createGoalsRouter(db));
    app.use('/api/clients', createClientsRouter(db));
    server = await listen(app);
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterEach(async () => { await close(server); db.close(); });
  const call = (method, url, body) => fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const log = () => db.prepare('SELECT actor, text FROM activity_log ORDER BY id').all();
  const kr = (liveConfig) => ({ id: 'kr1', title: 'Late spots', start: 0, target: 10, current: 0, progress: 0, status: 'behind', ...(liveConfig ? { liveConfig } : {}) });
  const goal = (krs, extra = {}) => ({ id: 'g1', title: 'On air', status: 'behind', progress: 0, owner: 1, channel: 0, period: 'Q4', keyResults: krs, ...extra });

  it('making a KR live, changing its SQL or connection, and removing it each leave a row, attributed to the session', async () => {
    assert.equal((await call('POST', '/api/goals', goal([kr({ connectionId: 'c1', sql: 'SELECT 1 AS value', unit: 'n', direction: 'hi' })]))).status, 201);
    assert.equal((await call('PUT', '/api/goals/g1', goal([kr({ connectionId: 'c1', sql: 'SELECT 2 AS value', unit: 'n', direction: 'hi' })]))).status, 200);
    assert.equal((await call('PUT', '/api/goals/g1', goal([kr({ connectionId: 'c2', sql: 'SELECT 2 AS value', unit: 'n', direction: 'hi' })]))).status, 200);
    assert.equal((await call('PUT', '/api/goals/g1', goal([kr(null)]))).status, 200);
    assert.equal((await call('PUT', '/api/goals/g1', goal([kr(null)], { title: 'On air' }))).status, 200);
    const rows = log();
    assert.deepEqual(rows.map((r) => r.text), [
      "Made KR 'Late spots' on goal 'On air' live on connection 'c1'",
      "Changed the live query of KR 'Late spots' on goal 'On air'",
      "Moved KR 'Late spots' on goal 'On air' from connection 'c1' to 'c2'",
      "Removed the live query of KR 'Late spots' on goal 'On air'",
    ]);
    assert.ok(rows.every((r) => r.actor === 'Ann'));
    assert.ok(!rows.some((r) => r.text.includes('SELECT')), 'the SQL text stays in the KR, not the log');
  });

  it("a client's connection binding and SQL overrides are audited; a rename is not", async () => {
    const client = { id: 'cl1', name: 'VRT', connectionId: 'c1', color: '#000', channels: [] };
    assert.equal((await call('POST', '/api/clients', client)).status, 201);
    await call('PUT', '/api/clients/cl1', { ...client, name: 'VRT 1' });
    await call('PUT', '/api/clients/cl1', { ...client, connectionId: 'c2' });
    await call('PUT', '/api/clients/cl1', { ...client, connectionId: 'c2', sqlOverrides: { 'krt-1': 'SELECT 3 AS value' } });
    assert.deepEqual(log().map((r) => r.text), [
      "Bound client 'VRT' to connection 'c2' (was 'c1')",
      "Changed the SQL overrides of client 'VRT'",
    ]);
  });
});

describe('T8: one KPI poll pass serves every session', () => {
  const { createWhatsonRouter } = require('../routes/whatson.cjs');
  it('ten concurrent polls run each KPI once; a poll within the window is answered from memory; a KPI save starts afresh', async () => {
    const db = createDB(':memory:');
    runMigrations(db, path.join(__dirname, '..', 'migrations'));
    let runs = 0;
    const core = { runQueryWithTimeout: async () => { runs++; await new Promise((r) => setTimeout(r, 50)); return [{ VALUE: runs }]; } };
    const config = { connections: [{ id: 'c1', type: 'postgres' }], kpiDefinitions: [{ id: 'k1', name: 'KPI', connectionId: 'c1', sql: 'SELECT 1 AS value' }] };
    const history = {};
    const store = { loadConfig: () => structuredClone(config), saveConfig() {}, loadHistory: () => history, saveHistory() {} };
    const cipher = { available: true, enforced: false, unprotected: false, encrypt: (v) => v, decrypt: (v) => v };
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: 1, role: 'owner' }; next(); });
    app.use('/api', createWhatsonRouter({ db, mode: 'desktop', core, store, cipher }));
    const server = await listen(app);
    const url = `http://127.0.0.1:${server.address().port}/api`;
    try {
      const answers = await Promise.all(Array.from({ length: 10 }, () => fetch(`${url}/kpi/poll`).then((r) => r.json())));
      assert.equal(runs, 1, 'one pass for ten sessions');
      assert.ok(answers.every((a) => a[0].current === 1));
      assert.equal(history.k1.length, 1, 'one history point, not ten');
      assert.equal((await (await fetch(`${url}/kpi/poll`)).json())[0].current, 1);
      assert.equal(runs, 1, 'answered from memory');
      await fetch(`${url}/kpis`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(config.kpiDefinitions[0]) });
      assert.equal((await (await fetch(`${url}/kpi/poll`)).json())[0].current, 2, 'a changed KPI is polled again');
    } finally {
      await close(server);
      db.close();
    }
  });
});
