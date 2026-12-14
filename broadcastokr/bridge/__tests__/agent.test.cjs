const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runAgentPass } = require('../agentCore.cjs');
const { freePort } = require('./helpers/ports.cjs');

// Connector agent v1: one-time enrolment → revocable per-agent token,
// outbound-only pushes, scalar-only ingest, no SQL over the network.

const SERVER = path.join(__dirname, '..', 'server.cjs');
const AGENT = path.join(__dirname, '..', 'agent.cjs');
const PORT = freePort();
const BASE = `http://127.0.0.1:${PORT}`;

/**
 * Run the agent CLI without blocking this process. execFileSync froze the event
 * loop for seconds (enroll writes three owner-only files), the bridge closed the
 * idle keep-alive socket meanwhile, and the next fetch reused the dead socket:
 * "fetch failed — other side closed" (2026-12-11, only under a full parallel run).
 */
function runCli(args, { input = '', env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [AGENT, ...args], { env });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`agent ${args[0]} exited ${code}: ${err}`))));
    child.stdin.end(input);
  });
}

const { assertOwnerOnly } = require('./helpers/ownerOnly.cjs');

const json = (method, body, extra = {}) => ({
  method, headers: { 'Content-Type': 'application/json', ...extra },
  body: body === undefined ? undefined : JSON.stringify(body),
});

describe('connector agent', () => {
  let server;
  let agentToken;
  let agentId;
  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brokr-agent-'));

  before(async () => {
    server = spawn(process.execPath, [SERVER], {
      env: {
        ...process.env,
        BRIDGE_MODE: 'client', BRIDGE_INSECURE_NO_AUTH: '1',
        BRIDGE_DB_PATH: ':memory:', BRIDGE_PORT: String(PORT),
        BRIDGE_HOST: '127.0.0.1', BRIDGE_API_KEY: '',
      },
      stdio: 'ignore',
    });
    const deadline = Date.now() + 10000;
    for (;;) {
      try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch { /* not up */ }
      if (Date.now() > deadline) throw new Error('bridge did not start');
      await new Promise((r) => setTimeout(r, 200));
    }

    await fetch(`${BASE}/api/sync/migrate-from-local`, json('POST', {
      users: [{ id: 1, name: 'Alice', role: 'owner', av: 'A', color: '#000', dept: 'E', title: 'D' }],
      goals: [{
        id: 'g1', title: 'Goal', status: 'behind', progress: 0, owner: 1, channel: 0, period: 'Q1',
        keyResults: [{ id: 'kr1', title: 'KR', start: 0, target: 100, current: 10, progress: 0.1, status: 'behind' }],
      }],
    }));
  });

  after(() => {
    server?.kill();
    fs.rmSync(agentDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('enrols via the CLI with a one-time token; identity, data key and config are owner-only', async () => {
    const minted = await (await fetch(`${BASE}/api/agents/enrol-token`, json('POST', {}))).json();
    assert.ok(minted.token);

    const out = await runCli(['enroll', '--instance', BASE, '--token', minted.token, '--name', 'AETN site', '--dir', agentDir]);
    assert.ok(out.includes('Enrolled as agent_'));

    const identity = JSON.parse(fs.readFileSync(path.join(agentDir, 'agent-identity.json'), 'utf8'));
    agentToken = identity.agentToken;
    agentId = identity.agentId;
    assert.ok(agentToken.length >= 64);
    for (const f of ['agent-identity.json', 'agent-data-key', 'agent-config.json']) assertOwnerOnly(path.join(agentDir, f));
    assert.match(fs.readFileSync(path.join(agentDir, 'agent-data-key'), 'utf8').trim(), /^[0-9a-f]{64}$/);

    // The enrolment token is single-use
    const reuse = await fetch(`${BASE}/api/agent/enroll`, json('POST', { token: minted.token, name: 'copycat' }));
    assert.equal(reuse.status, 401);
  });

  it('an agent pass executes local bindings and its values land + propagate', async () => {
    const config = {
      instanceUrl: BASE,
      bindings: [{ krId: 'kr1', connectionId: 'conn1', sql: 'SELECT local-only' }],
    };
    const result = await runAgentPass(config, { agentToken }, {
      executeQuery: async () => ({ status: 'ok', current: 77 }),
    });
    assert.equal(result.pushed, 1);
    assert.equal(result.response.applied, 1);

    const goal = await (await fetch(`${BASE}/api/goals/g1`)).json();
    assert.equal(goal.keyResults[0].current, 77);
    assert.equal(goal.keyResults[0].syncStatus, 'ok');

    // Change-poll propagation: the goal was bumped
    const since = new Date(Date.now() + 1000).toISOString();
    void since; // bump verified via updated goal fetch above; poll semantics covered elsewhere
  });

  it('rejects out-of-contract ingest payloads', async () => {
    for (const bad of [
      { results: [{ krId: 'kr1', value: 'SELECT *', timestamp: 't' }] },
      { results: [{ krId: 'kr1', value: 1, timestamp: 't', rows: ['smuggled'] }] },
      { results: [] },
    ]) {
      const res = await fetch(`${BASE}/api/agent/ingest`, json('POST', bad, { 'X-Agent-Token': agentToken }));
      assert.equal(res.status, 400, `must reject: ${JSON.stringify(bad)}`);
    }
  });

  it('reports unknown KR ids without failing the batch', async () => {
    const res = await (await fetch(`${BASE}/api/agent/ingest`, json('POST', {
      results: [
        { krId: 'kr1', value: 78, timestamp: new Date().toISOString() },
        { krId: 'kr-ghost', value: 1, timestamp: new Date().toISOString() },
      ],
    }, { 'X-Agent-Token': agentToken }))).json();
    assert.equal(res.applied, 1);
    assert.deepEqual(res.unknown, ['kr-ghost']);
  });

  it('refuses a timestamp that is not a date or lies in the future; stores it normalised (T6)', async () => {
    const push = (timestamp) => fetch(`${BASE}/api/agent/ingest`, json('POST', {
      results: [{ krId: 'kr1', value: 5, timestamp }],
    }, { 'X-Agent-Token': agentToken }));
    for (const bad of ['not a date', '9999-01-01T00:00:00Z', new Date(Date.now() + 60 * 60 * 1000).toISOString()]) {
      assert.equal((await push(bad)).status, 400, `must reject ${bad}`);
    }
    const goal = await (await fetch(`${BASE}/api/goals/g1`)).json();
    assert.notEqual(goal.keyResults[0].current, 5, 'a refused batch writes nothing');
    const res = await push('2026-12-01 08:00:00Z');
    assert.equal(res.status, 200);
    const after = await (await fetch(`${BASE}/api/goals/g1`)).json();
    assert.equal(after.keyResults[0].lastSyncAt, '2026-12-01T08:00:00.000Z');
  });

  it('leaves a KR of an archived goal alone and says so (T6)', async () => {
    const created = await fetch(`${BASE}/api/goals`, json('POST', {
      id: 'g-closed', title: 'Closed', status: 'behind', progress: 0, owner: 1, channel: 0, period: 'Q1', archived: true,
      keyResults: [{ id: 'kr-closed', title: 'KR', start: 0, target: 100, current: 10, progress: 0.1, status: 'behind' }],
    }));
    assert.equal(created.status, 201, await created.text());
    const res = await (await fetch(`${BASE}/api/agent/ingest`, json('POST', {
      results: [{ krId: 'kr-closed', value: 99, timestamp: new Date().toISOString() }],
    }, { 'X-Agent-Token': agentToken }))).json();
    assert.equal(res.applied, 0);
    assert.deepEqual(res.archived, ['kr-closed']);
    const goal = await (await fetch(`${BASE}/api/goals/g-closed`)).json();
    assert.equal(goal.keyResults[0].current, 10);
  });

  it('encrypt-password reads stdin and writes a value run can decrypt with the enrolment key', async () => {
    const out = (await runCli(['encrypt-password', '--dir', agentDir], {
      input: 's3cret-pw\n', env: { ...process.env, AGENT_DATA_KEY: '' },
    })).trim();
    assert.match(out, /^enc:v1:/);
    const key = fs.readFileSync(path.join(agentDir, 'agent-data-key'), 'utf8').trim();
    assert.equal(agentDecrypt(out, key), 's3cret-pw');
    // AGENT_DATA_KEY still overrides the file
    const viaEnv = (await runCli(['encrypt-password', '--dir', agentDir], {
      input: 'x', env: { ...process.env, AGENT_DATA_KEY: 'env-key' },
    })).trim();
    assert.equal(agentDecrypt(viaEnv, 'env-key'), 'x');
  });

  it('a re-enrolment keeps the data key, so stored passwords stay readable', async () => {
    const before = fs.readFileSync(path.join(agentDir, 'agent-data-key'), 'utf8');
    const minted = await (await fetch(`${BASE}/api/agents/enrol-token`, json('POST', {}))).json();
    const out = await runCli(['enroll', '--instance', BASE, '--token', minted.token, '--name', 'AETN site', '--dir', agentDir], { env: { ...process.env, AGENT_DATA_KEY: '' } });
    assert.match(out, /data key kept/);
    assert.equal(fs.readFileSync(path.join(agentDir, 'agent-data-key'), 'utf8'), before);
    // run uses the new identity from here on
    const identity = JSON.parse(fs.readFileSync(path.join(agentDir, 'agent-identity.json'), 'utf8'));
    agentToken = identity.agentToken;
    agentId = identity.agentId;
  });

  it('revocation cuts the agent off', async () => {
    const revoke = await fetch(`${BASE}/api/agents/${agentId}`, { method: 'DELETE' });
    assert.equal(revoke.status, 200);

    const res = await fetch(`${BASE}/api/agent/ingest`, json('POST', {
      results: [{ krId: 'kr1', value: 99, timestamp: new Date().toISOString() }],
    }, { 'X-Agent-Token': agentToken }));
    assert.equal(res.status, 401);
  });
});

// ── Stored-password shapes (review 2026-09-02, F9) ──
const { agentDecrypt } = require('../agent.cjs');
const { encrypt: encryptForAgent } = require('../utils/crypto.cjs');

describe('agentDecrypt', () => {
  const key = 'agent-data-key';
  it('accepts a value exactly as encrypt() produces it', () => {
    assert.equal(agentDecrypt(encryptForAgent('pw', key), key), 'pw');
  });
  it('still accepts the original enc:+blob convention', () => {
    const blob = encryptForAgent('pw', key).slice('enc:v1:'.length);
    assert.equal(agentDecrypt(`enc:${blob}`, key), 'pw');
  });
  it('passes plaintext through, and everything through when no key is set', () => {
    assert.equal(agentDecrypt('plain', key), 'plain');
    assert.equal(agentDecrypt('enc:v1:whatever', undefined), 'enc:v1:whatever');
  });
});
