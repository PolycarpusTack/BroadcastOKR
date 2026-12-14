const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { parseAllowedDomains, checkSignIn, endSessionsOutsidePolicy } = require('../signInPolicy.cjs');
const { createDB } = require('../db/connection.cjs');
const { runMigrations } = require('../db/migrate.cjs');
const { startMockIdp } = require('./helpers/mockIdp.cjs');
const { freePort } = require('./helpers/ports.cjs');

// Threat model T4 (2026-12-11): who may sign in to a cloud instance.

describe('sign-in policy: parsing BRIDGE_OIDC_ALLOWED_DOMAINS', () => {
  it('unset or blank means no policy', () => {
    assert.deepEqual(parseAllowedDomains(undefined), []);
    assert.deepEqual(parseAllowedDomains('  '), []);
  });

  it('normalises case, spaces, a leading @ and duplicates', () => {
    assert.deepEqual(parseAllowedDomains(' VRT.be, @mediagenix.tv ,vrt.be,'), ['vrt.be', 'mediagenix.tv']);
  });

  it('refuses anything that is not a domain, so the bridge does not start on a misread policy', () => {
    for (const bad of ['*.vrt.be', 'vrt', 'ann@vrt.be', 'vrt .be', 'http://vrt.be']) {
      assert.throws(() => parseAllowedDomains(bad), /not a domain/, bad);
    }
  });
});

describe('sign-in policy: checking claims', () => {
  const vrt = ['vrt.be'];

  it('admits everyone when there is no policy', () => {
    assert.deepEqual(checkSignIn([], { email: 'x@elsewhere.com' }), { ok: true });
    assert.deepEqual(checkSignIn([], {}), { ok: true });
  });

  it('admits a listed domain whatever its case', () => {
    assert.equal(checkSignIn(vrt, { email: 'Ann@VRT.be' }).ok, true);
    assert.equal(checkSignIn(vrt, { email: 'ann@vrt.be', email_verified: true }).ok, true);
  });

  it('matches the domain exactly: no subdomains, no look-alikes', () => {
    for (const email of ['ann@news.vrt.be', 'ann@vrt.be.evil.com', 'ann@evilvrt.be', 'vrt.be@evil.com']) {
      assert.deepEqual(checkSignIn(vrt, { email }), { ok: false, reason: 'domain_not_allowed' }, email);
    }
  });

  it('refuses a missing or malformed e-mail, and one the IdP did not verify', () => {
    assert.equal(checkSignIn(vrt, {}).reason, 'no_email');
    assert.equal(checkSignIn(vrt, { email: 'vrt.be' }).reason, 'no_email');
    assert.equal(checkSignIn(vrt, { email: 'ann@' }).reason, 'no_email');
    assert.equal(checkSignIn(vrt, { email: 'ann@vrt.be', email_verified: false }).reason, 'email_unverified');
  });
});

describe('sign-in policy: sessions outside the policy end at startup', () => {
  it('removes only the sessions of users outside the listed domains', () => {
    const db = createDB(':memory:');
    runMigrations(db, path.join(__dirname, '..', 'migrations'));
    const addUser = (id, email) => db.prepare("INSERT INTO users (id, name, role, av, color, dept, title, email) VALUES (?, 'U', 'member', 'U', '#000', '', '', ?)").run(id, email);
    addUser(1, 'ann@vrt.be');
    addUser(2, 'bob@elsewhere.com');
    addUser(3, null);
    const far = new Date(Date.now() + 3600e3).toISOString();
    for (const [id, user] of [['s1', 1], ['s2', 2], ['s3', 3]]) {
      db.prepare('INSERT INTO sessions (id, user_id, expires_at, absolute_expires_at) VALUES (?, ?, ?, ?)').run(id, user, far, far);
    }
    assert.equal(endSessionsOutsidePolicy(db, []), 0, 'no policy touches nothing');
    assert.equal(endSessionsOutsidePolicy(db, ['vrt.be']), 2);
    assert.deepEqual(db.prepare('SELECT id FROM sessions').all().map((r) => r.id), ['s1']);
    db.close();
  });
});

describe('sign-in policy through the real server (client mode)', () => {
  const CLIENT_ID = 'brokr-test';
  let idp;
  let server;
  let base;
  let dir;

  const cookieOf = (res, name) => (res.headers.getSetCookie?.() || []).find((c) => c.startsWith(`${name}=`))?.split(';')[0] || null;

  async function start(extraEnv) {
    const port = freePort();
    base = `http://127.0.0.1:${port}`;
    server = spawn(process.execPath, [path.join(__dirname, '..', 'server.cjs')], {
      env: {
        ...process.env,
        BRIDGE_MODE: 'client',
        BRIDGE_OIDC_ISSUER: idp.issuer, BRIDGE_OIDC_CLIENT_ID: CLIENT_ID, BRIDGE_OIDC_CLIENT_SECRET: 'test-secret',
        BRIDGE_BASE_URL: base, BRIDGE_DB_PATH: path.join(dir, 'brokr.db'), BRIDGE_PORT: String(port),
        BRIDGE_HOST: '127.0.0.1', BRIDGE_API_KEY: '',
        ...extraEnv,
      },
      stdio: 'ignore',
    });
    const deadline = Date.now() + 10000;
    for (;;) {
      try { if ((await fetch(`${base}/api/health`)).ok) return; } catch { /* not up */ }
      if (server.exitCode !== null || Date.now() > deadline) throw new Error('bridge did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  async function stop() {
    // A killed process reports signalCode, not exitCode: waiting for its exit again would hang
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    const exited = new Promise((r) => server.once('exit', r));
    server.kill();
    await exited;
  }

  /** Runs the code flow; returns the callback response. */
  async function signIn(claims) {
    const login = await fetch(`${base}/api/auth/login`, { redirect: 'manual' });
    const state = new URL(login.headers.get('location')).searchParams.get('state');
    const code = idp.issueCode(claims);
    return fetch(`${base}/api/auth/callback?code=${code}&state=${state}`, {
      redirect: 'manual', headers: { Cookie: cookieOf(login, 'brokr_auth_flow') },
    });
  }

  before(async () => {
    idp = await startMockIdp({ clientId: CLIENT_ID });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brokr-t4-'));
  });

  after(async () => {
    await stop();
    idp?.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('without a policy anyone gets in; that session survives until the policy is set', async () => {
    await start({ BRIDGE_OIDC_ALLOWED_DOMAINS: '' });
    const owner = await signIn({ sub: 'u-ann', name: 'Ann', email: 'ann@vrt.be' });
    assert.equal(owner.status, 302);
    const outsider = await signIn({ sub: 'u-eve', name: 'Eve', email: 'eve@elsewhere.com' });
    assert.ok(cookieOf(outsider, 'brokr_session'), 'no policy: the outsider gets a session');
    await stop();
  });

  it('with a policy: the outsider\'s old session is ended, a new sign-in is refused, the owner still gets in', async () => {
    await start({ BRIDGE_OIDC_ALLOWED_DOMAINS: 'vrt.be' });

    const refused = await signIn({ sub: 'u-eve', name: 'Eve', email: 'eve@elsewhere.com' });
    assert.equal(refused.status, 302);
    assert.equal(refused.headers.get('location'), '/?signin=domain_not_allowed');
    assert.equal(cookieOf(refused, 'brokr_session'), null, 'a refused sign-in gets no session');

    const unverified = await signIn({ sub: 'u-mal', name: 'Mal', email: 'mal@vrt.be', email_verified: false });
    assert.equal(unverified.headers.get('location'), '/?signin=email_unverified');

    const newcomer = await signIn({ sub: 'u-new', name: 'Nora', email: 'nora@vrt.be' });
    assert.ok(cookieOf(newcomer, 'brokr_session'), 'a listed domain signs in');
    assert.equal(newcomer.headers.get('location'), '/');

    const ann = await signIn({ sub: 'u-ann', name: 'Ann', email: 'ann@VRT.be' });
    const session = cookieOf(ann, 'brokr_session');
    assert.ok(session);
    const me = await (await fetch(`${base}/api/auth/me`, { headers: { Cookie: session } })).json();
    assert.equal(me.role, 'owner');
    await stop();

    const db = new Database(path.join(dir, 'brokr.db'), { readonly: true });
    const eve = db.prepare("SELECT id FROM users WHERE sub = 'u-eve'").get();
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(eve.id).n, 0, 'the old outsider session ended at startup');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE sub = 'u-mal'").get().n, 0, 'a refused sign-in creates no user');
    const log = db.prepare("SELECT actor, text FROM activity_log WHERE text LIKE 'Refused sign-in%' ORDER BY id").all();
    db.close();
    assert.deepEqual(log, [
      { actor: 'system', text: "Refused sign-in for 'eve@elsewhere.com': domain_not_allowed" },
      { actor: 'system', text: "Refused sign-in for 'mal@vrt.be': email_unverified" },
    ]);
  });

  it('a malformed policy stops the bridge', async () => {
    const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.cjs')], {
      env: { ...process.env, BRIDGE_MODE: 'client', BRIDGE_OIDC_ISSUER: idp.issuer, BRIDGE_OIDC_CLIENT_ID: CLIENT_ID,
        BRIDGE_OIDC_CLIENT_SECRET: 'x', BRIDGE_BASE_URL: 'http://127.0.0.1:1', BRIDGE_DB_PATH: ':memory:',
        BRIDGE_PORT: String(freePort()), BRIDGE_HOST: '127.0.0.1', BRIDGE_OIDC_ALLOWED_DOMAINS: '*.vrt.be' },
      stdio: 'ignore',
    });
    assert.equal(await new Promise((r) => proc.on('exit', r)), 1);
  });
});
