const { createRouter } = require('../utils/router.cjs');
const {
  oracledb, pg, assertSelectOnly, buildBinds, scalarResult, SCALAR_MESSAGES,
  getTablesQuery, getColumnsQuery, wrapPreviewQuery, getTestQuery, oracleLibDir,
} = require('../whatson/core.cjs');
const { getKpiTemplates } = require('../whatson/templates.cjs');
const { applySyncedValue } = require('../liveSync.cjs');

const MASKED = '***';

/**
 * What /api/test-connection should actually try. The form sends a plaintext
 * password; a *stored* connection re-tested from the client only holds the
 * mask the API handed it (GET /api/connections), so the literal "***" used
 * to be sent to the database and every saved connection tested red (R1 rig,
 * finding 27). With an id and a masked or absent password, the stored secret
 * is substituted — still ciphertext here; `decrypt` unwraps it at use.
 */
function resolveTestConnection(body, config) {
  const conn = body || {};
  const masked = conn.password === undefined || conn.password === '' || conn.password === MASKED;
  if (!masked || !conn.id) return conn;
  const stored = (config.connections || []).find((c) => c.id === conn.id);
  if (!stored) return conn;
  // The stored secret only goes back to the server it was saved for: with a
  // changed host the caller would otherwise receive it (PostgreSQL hands the
  // password to whichever server asks — threat model 2026-12-11, T2)
  if (holdsSecret(stored) && !sameTarget(conn, stored)) return { ...conn, password: undefined, secretWithheld: true };
  return { ...conn, password: stored.password };
}

const norm = (v) => (v == null ? '' : String(v).trim());
/** Same database account on the same server: what a stored password was given for. */
function sameTarget(a, b) {
  return norm(a.type || 'oracle') === norm(b.type || 'oracle')
    && norm(a.host).toLowerCase() === norm(b.host).toLowerCase()
    && norm(a.port) === norm(b.port)
    && norm(a.service) === norm(b.service)
    && norm(a.user) === norm(b.user);
}

/** A stored value that is a real secret (a masked save of a new connection stores the mask itself). */
const holdsSecret = (stored) => Boolean(stored && stored.password && stored.password !== MASKED);

const PASSWORD_REQUIRED = {
  error: 'password_required',
  detail: 'The server, port, database or account changed: enter the password again. A saved password is only reused for the server it was saved for.',
};

/**
 * One readable line for a failed connection test. The route is owner-only and
 * the operator is the one who has to fix the host, port, service, account or
 * password, so hiding the driver's reason behind "Connection test failed" only
 * sent them to the bridge log (R1 rig, Yannick, 2026-09-03). Drivers never echo
 * the password; the first line of the message plus the code is what helps.
 */
function describeConnectionError(err) {
  const firstLine = String(err?.message || err || 'unknown error').split(/\r?\n/)[0].trim();
  const code = err?.code || (err?.errorNum ? `ORA-${String(err.errorNum).padStart(5, '0')}` : '');
  const hint = {
    ECONNREFUSED: 'nothing is listening on that host and port',
    ENOTFOUND: 'host name does not resolve',
    ETIMEDOUT: 'no answer from that host and port (firewall?)',
    '28P01': 'password authentication failed',
    '3D000': 'database does not exist',
    '08001': 'could not reach the server',
  }[code];
  const codePart = code && !firstLine.includes(code) ? `${code}: ` : '';
  return `Connection test failed — ${codePart}${firstLine}${hint ? ` (${hint})` : ''}`;
}

/**
 * The WHATS'ON-facing route family: connection management, schema browsing,
 * query preview, and KPI/live-KR execution. Mounted at /api. `core` comes
 * from createWhatsonCore, `store` from createConfigStore, and `cipher` from
 * createCredentialCipher — when the cipher reports itself unavailable, routes
 * that would persist a new secret refuse rather than storing it in the clear.
 */
function createWhatsonRouter({ db, mode = 'desktop', core, store, cipher, syncNow }) {
  const { encrypt, decrypt } = cipher;
  const { audit } = require('../audit.cjs');
  const cloud = mode !== 'desktop';
  const auditSql = (req, what) => { if (cloud && db) audit(db, req, what); };
  const router = createRouter();
  const { loadConfig, saveConfig, loadHistory, saveHistory } = store;

  /**
   * Refuse-while-referenced (D-3 ADR): a connection a client, a live KR or a
   * Dashboard KPI still names is not deleted — the response names them and
   * the operator rebinds first. Returns the 409 body, or null when unreferenced.
   */
  const connectionInUse = (conn) => {
    if (!store.referencesTo) return null;
    const refs = store.referencesTo(conn.id);
    const parts = [
      ...refs.clients.map((c) => `client ${c.name}`),
      ...refs.keyResults.map((kr) => `live KR "${kr.title}" (goal ${kr.goalTitle})`),
      ...refs.kpiDefinitions.map((k) => `Dashboard KPI "${k.name}"`),
    ];
    if (parts.length === 0) return null;
    return {
      error: 'connection_in_use',
      detail: `Connection '${conn.name || conn.id}' is still used by ${parts.join(', ')}. Rebind them before deleting it.`,
      ...refs,
    };
  };

  /** Refuse to persist a secret we cannot protect (D-2). */
  const CREDENTIALS_UNPROTECTED = {
    error: 'Credential encryption is not configured on this instance. '
      + 'Set BRIDGE_ENCRYPTION_KEY before storing database credentials.',
  };

  // Get/save config
  router.get('/config', (req, res) => {
    const config = loadConfig();
    const safe = {
      ...config,
      connections: config.connections.map(c => ({ ...c, password: MASKED })),
    };
    res.json(safe);
  });

  router.post('/config', (req, res) => {
    const config = loadConfig();
    const incoming = req.body;

    if (incoming.connections) {
      // Same rules as POST /connections: a masked password keeps the stored
      // one; a new one is refused without a key and encrypted with one. This
      // used to store whatever arrived, in the clear — a second write path
      // that undid the D-2 guarantee (review 2026-09-02, F7).
      const arrivingSecret = incoming.connections.some((c) => c.password && c.password !== MASKED);
      if (cipher.unprotected && arrivingSecret) {
        return res.status(503).json(CREDENTIALS_UNPROTECTED);
      }
      const keepsSecretElsewhere = incoming.connections.some((c) => {
        const stored = c.password === MASKED && config.connections.find((x) => x.id === c.id);
        return holdsSecret(stored) && !sameTarget(c, stored);
      });
      if (keepsSecretElsewhere) return res.status(400).json(PASSWORD_REQUIRED);
      incoming.connections = incoming.connections.map((c) => ({
        ...c,
        password: c.password === MASKED
          ? (config.connections.find(x => x.id === c.id)?.password || '')
          : (c.password ? encrypt(c.password) : ''),
      }));
    }

    if (incoming.connections) {
      const keeping = new Set(incoming.connections.map((c) => c.id));
      for (const existing of config.connections) {
        if (keeping.has(existing.id)) continue;
        const inUse = connectionInUse(existing);
        if (inUse) return res.status(409).json(inUse);
      }
    }

    const ALLOWED_KEYS = ['connections', 'kpiDefinitions', 'pollIntervalMs'];
    const filtered = {};
    for (const key of ALLOWED_KEYS) {
      if (key in incoming) filtered[key] = incoming[key];
    }
    saveConfig({ ...config, ...filtered });
    auditSql(req, 'Updated bridge configuration');
    res.json({ ok: true });
  });

  // Test connection (supports both Oracle and PostgreSQL)
  router.post('/test-connection', async (req, res) => {
    const resolved = resolveTestConnection(req.body, loadConfig());
    if (resolved.secretWithheld) return res.json({ ok: false, message: PASSWORD_REQUIRED.detail });
    const { type, host, port, service, user, password, clientDir } = resolved;
    const dbType = type || 'oracle';
    // The form sends a plaintext password; a stored connection re-tested from
    // the client sends back what it holds. `decrypt` passes plaintext through
    // and unwraps marked ciphertext, so both callers are handled without the
    // route having to guess which one it is talking to.
    const decryptedPassword = decrypt(password);

    try {
      if (dbType === 'postgres') {
        if (!pg) return res.json({ ok: false, message: 'pg driver not installed. Run: npm install pg' });
        const client = new pg.Client({ host, port, database: service, user, password: decryptedPassword });
        await client.connect();
        try {
          await client.query('SELECT 1 AS test');
        } finally {
          await client.end().catch(() => {});
        }
      } else {
        if (!oracledb) return res.json({ ok: false, message: 'oracledb driver not installed. Run: npm install oracledb' });
        try { oracledb.initOracleClient({ libDir: oracleLibDir({ clientDir }, { connectionClientDir: !cloud }) }); } catch { /* already initialised */ }
        const conn = await oracledb.getConnection({
          user, password: decryptedPassword,
          connectString: `${host}:${port}/${service}`,
        });
        try {
          await conn.execute(getTestQuery({ type: 'oracle' }));
        } finally {
          await conn.close().catch(() => {});
        }
      }
      res.json({ ok: true, message: `${dbType === 'postgres' ? 'PostgreSQL' : 'Oracle'} connection successful` });
    } catch (err) {
      console.error('Connection test failed:', err);
      res.json({ ok: false, message: describeConnectionError(err) });
    }
  });

  // Save connection
  router.post('/connections', (req, res) => {
    const conn = req.body;
    // A masked password means "keep the existing one" — no new secret arrives,
    // so renaming or re-tagging a connection stays possible without a key.
    if (cipher.unprotected && conn.password && conn.password !== MASKED) {
      return res.status(503).json(CREDENTIALS_UNPROTECTED);
    }
    const config = loadConfig();
    if (!conn.id) conn.id = `conn_${Date.now()}`;
    const idx = (config.connections || []).findIndex(c => c.id === conn.id);
    if (idx >= 0) {
      // Preserve password if masked — for the same server and account only
      const stored = config.connections[idx];
      if (conn.password === MASKED && holdsSecret(stored) && !sameTarget(conn, stored)) {
        return res.status(400).json(PASSWORD_REQUIRED);
      }
      conn.password = conn.password === MASKED ? stored.password : encrypt(conn.password);
      config.connections[idx] = conn;
    } else {
      conn.password = encrypt(conn.password);
      config.connections = [...(config.connections || []), conn];
    }
    saveConfig(config);
    auditSql(req, `Saved database connection '${conn.name || conn.id}'`);
    res.json({ ok: true, connection: { ...conn, password: MASKED } });
  });

  // Delete connection
  router.delete('/connections/:id', (req, res) => {
    const config = loadConfig();
    const existing = (config.connections || []).find(c => c.id === req.params.id);
    const inUse = existing && connectionInUse(existing);
    if (inUse) return res.status(409).json(inUse);
    config.connections = (config.connections || []).filter(c => c.id !== req.params.id);
    saveConfig(config);
    auditSql(req, `Deleted database connection '${req.params.id}'`);
    res.json({ ok: true });
  });

  // Get connections (masked)
  router.get('/connections', (req, res) => {
    const config = loadConfig();
    res.json((config.connections || []).map(c => ({ ...c, password: MASKED })));
  });

  // Browse schema tables
  router.post('/tables', async (req, res) => {
    const { connectionId } = req.body;
    const config = loadConfig();
    const connConfig = config.connections.find(c => c.id === connectionId);
    if (!connConfig) return res.status(400).json({ error: 'Connection not found' });

    try {
      const q = getTablesQuery(connConfig);
      let rows;
      if (connConfig.type === 'postgres') {
        const pool = core.getPgPool(connConfig);
        const result = await pool.query(q.sql, q.params);
        rows = result.rows;
      } else {
        rows = await core.runOracleQuery(connConfig, q.sql, q.params);
      }
      res.json(rows);
    } catch (err) {
      console.error('Schema tables query failed:', err);
      res.status(500).json({ error: 'Failed to retrieve tables' });
    }
  });

  // Browse table columns
  router.post('/columns', async (req, res) => {
    const { connectionId, tableName } = req.body;
    const config = loadConfig();
    const connConfig = config.connections.find(c => c.id === connectionId);
    if (!connConfig) return res.status(400).json({ error: 'Connection not found' });

    try {
      const q = getColumnsQuery(connConfig, tableName);
      let rows;
      if (connConfig.type === 'postgres') {
        const pool = core.getPgPool(connConfig);
        const result = await pool.query(q.sql, q.params);
        rows = result.rows;
      } else {
        rows = await core.runOracleQuery(connConfig, q.sql, q.params);
      }
      res.json(rows);
    } catch (err) {
      console.error('Schema columns query failed:', err);
      res.status(500).json({ error: 'Failed to retrieve columns' });
    }
  });

  // Fetch channels for a connection (tries PSICHANNEL then PSITRANSMISSION)
  router.post('/channels', async (req, res) => {
    const { connectionId } = req.body;
    if (!connectionId) return res.status(400).json({ error: 'connectionId is required' });

    const config = loadConfig();
    const connConfig = config.connections.find(c => c.id === connectionId);
    if (!connConfig) return res.status(400).json({ error: 'Connection not found' });

    // The schema is per-install (PSI is only the common default), so honour the
    // connection's configured schema rather than hardcoding the owner prefix.
    const isPg = connConfig.type === 'postgres';
    const schema = connConfig.schema || 'PSI';
    // A schema name cannot be bound as a parameter, so it is interpolated —
    // constrain it to a plain identifier even though it comes from owner-only
    // stored config rather than from the request.
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(schema)) {
      return res.status(400).json({ error: 'Connection schema is not a valid identifier' });
    }
    const s = isPg ? schema.toLowerCase() : schema.toUpperCase();

    const channelQueries = isPg
      ? [
          `SELECT DISTINCT ch_id AS id, ch_description AS name, ch_internalvalue AS "internalValue", ch_kind AS "channelKind" FROM ${s}.psichannel ORDER BY ch_description`,
          `SELECT DISTINCT tx_id_channel AS id, tx_id_channel AS name FROM ${s}.psitransmission ORDER BY tx_id_channel`,
        ]
      : [
          `SELECT DISTINCT CH_ID AS id, CH_DESCRIPTION AS name, CH_INTERNALVALUE AS "internalValue", CH_KIND AS "channelKind" FROM ${s}.PSICHANNEL ORDER BY CH_DESCRIPTION`,
          `SELECT DISTINCT TX_ID_CHANNEL AS id, TX_ID_CHANNEL AS name FROM ${s}.PSITRANSMISSION ORDER BY TX_ID_CHANNEL`,
        ];

    for (const sql of channelQueries) {
      try {
        const rows = await core.runQuery(connConfig, sql, {});
        if (rows && rows.length > 0) {
          return res.json(rows.map(r => ({
            id: String(r.id || r.ID || ''),
            name: String(r.name || r.NAME || ''),
            internalValue: r.internalValue || r.INTERNALVALUE || undefined,
            channelKind: r.channelKind || r.CHANNELKIND || undefined,
          })));
        }
      } catch {
        // Try next query
      }
    }

    res.json([]);
  });

  // Preview query (limit 20 rows)
  router.post('/preview-query', async (req, res) => {
    const { connectionId, sql } = req.body;
    const config = loadConfig();
    const connConfig = config.connections.find(c => c.id === connectionId);
    if (!connConfig) return res.status(400).json({ error: 'Connection not found' });

    auditSql(req, `Previewed SQL on '${connConfig.name || connectionId}'`);
    try {
      assertSelectOnly(sql);
      const safeSql = wrapPreviewQuery(connConfig, sql);
      const rows = await core.runQuery(connConfig, safeSql);
      res.json(rows);
    } catch (err) {
      console.error('Query preview failed:', err);
      res.status(500).json({ error: 'Query preview failed' });
    }
  });

  // KPI definitions CRUD
  router.get('/kpis', (req, res) => {
    const config = loadConfig();
    res.json(config.kpiDefinitions || []);
  });

  router.post('/kpis', (req, res) => {
    const config = loadConfig();
    const kpi = req.body;
    if (!kpi.id) kpi.id = `kpi_${Date.now()}`;
    const idx = (config.kpiDefinitions || []).findIndex(k => k.id === kpi.id);
    const previous = idx >= 0 ? config.kpiDefinitions[idx] : null;
    // A Dashboard KPI is SQL every poll runs (T9)
    forgetKpiPoll();
    if (!previous) auditSql(req, `Added Dashboard KPI '${kpi.name || kpi.id}'`);
    else if (previous.sql !== kpi.sql || previous.connectionId !== kpi.connectionId) {
      auditSql(req, `Changed the query of Dashboard KPI '${kpi.name || kpi.id}'`);
    }
    if (idx >= 0) {
      config.kpiDefinitions[idx] = kpi;
    } else {
      config.kpiDefinitions = [...(config.kpiDefinitions || []), kpi];
    }
    saveConfig(config);
    res.json({ ok: true, kpi });
  });

  router.delete('/kpis/:id', (req, res) => {
    const config = loadConfig();
    config.kpiDefinitions = (config.kpiDefinitions || []).filter(k => k.id !== req.params.id);
    saveConfig(config);
    auditSql(req, `Deleted Dashboard KPI '${req.params.id}'`);
    forgetKpiPoll();
    res.json({ ok: true });
  });

  // Execute a single KPI query and return current value
  router.post('/kpi/execute', async (req, res) => {
    const { kpiId } = req.body;
    const config = loadConfig();
    const kpi = (config.kpiDefinitions || []).find(k => k.id === kpiId);
    if (!kpi) return res.status(404).json({ error: 'KPI not found' });

    const connConfig = config.connections.find(c => c.id === kpi.connectionId);
    if (!connConfig) return res.status(400).json({ error: 'Connection not found for KPI' });

    try {
      const rows = await core.runQuery(connConfig, kpi.sql, buildBinds(kpi));
      // Match the execute-batch contract: no rows or a NULL scalar is no_data, never a fabricated 0
      const result = scalarResult(rows, SCALAR_MESSAGES);
      if (result.status !== 'ok') return res.json(result);
      const value = result.current;
      const history = loadHistory();
      if (!history[kpiId]) history[kpiId] = [];
      history[kpiId].push({ timestamp: new Date().toISOString(), value });
      if (history[kpiId].length > 100) history[kpiId] = history[kpiId].slice(-100);
      saveHistory(history);

      res.json({ value, timestamp: new Date().toISOString() });
    } catch (err) {
      console.error('KPI execute failed:', err);
      res.status(500).json({ error: 'KPI query execution failed' });
    }
  });

  // Get all live KPI values (poll all)
  // One poll pass serves every session (T8, 2026-12-11): concurrent requests
  // share the pass in flight, and a pass younger than KPI_POLL_MIN_MS is
  // answered from memory. Every signed-in browser used to run every KPI
  // against WHATS'ON (up to 15 s each) and append its own history points.
  const KPI_POLL_MIN_MS = Number(process.env.BRIDGE_KPI_POLL_MIN_MS) || 30_000;
  let pollCache = null;
  let pollInFlight = null;
  const forgetKpiPoll = () => { pollCache = null; };

  router.get('/kpi/poll', async (req, res) => {
    if (pollCache && Date.now() - pollCache.at < KPI_POLL_MIN_MS) return res.json(pollCache.results);
    if (!pollInFlight) {
      pollInFlight = runKpiPoll()
        .then((results) => { pollCache = { at: Date.now(), results }; return results; })
        .finally(() => { pollInFlight = null; });
    }
    try {
      res.json(await pollInFlight);
    } catch (err) {
      console.error('KPI poll failed:', err);
      res.status(500).json({ error: 'KPI poll failed' });
    }
  });

  async function runKpiPoll() {
    const config = loadConfig();
    const history = loadHistory();
    const results = [];

    for (const kpi of (config.kpiDefinitions || [])) {
      const connConfig = config.connections.find(c => c.id === kpi.connectionId);
      if (!connConfig) {
        results.push({ id: kpi.id, name: kpi.name, error: 'No connection' });
        continue;
      }
      try {
        const rows = await core.runQueryWithTimeout(connConfig, kpi.sql, buildBinds(kpi));
        const result = scalarResult(rows, SCALAR_MESSAGES);
        if (result.status !== 'ok') {
          results.push({ id: kpi.id, name: kpi.name, status: result.status, error: result.error });
          continue;
        }
        const value = result.current;

        if (!history[kpi.id]) history[kpi.id] = [];
        history[kpi.id].push({ timestamp: new Date().toISOString(), value });
        if (history[kpi.id].length > 100) history[kpi.id] = history[kpi.id].slice(-100);

        results.push({
          id: kpi.id,
          name: kpi.name,
          unit: kpi.unit,
          direction: kpi.direction,
          target: kpi.target,
          current: value,
          trend: (history[kpi.id] || []).slice(-10).map(h => h.value),
          lastUpdated: new Date().toISOString(),
        });
      } catch (err) {
        console.error(`KPI poll failed for ${kpi.id}:`, err);
        results.push({ id: kpi.id, name: kpi.name, error: 'KPI query failed' });
      }
    }

    saveHistory(history);
    return results;
  }

  /**
   * Is this query exactly the one stored on the KR it names? Non-owners may
   * trigger stored live KRs but never supply SQL of their own (review
   * 2026-09-02, F5: gating the route ownerOnly broke every manager sync path
   * in the app, because the app syncs stored SQL through this route).
   */
  /**
   * The KR row whose stored liveConfig this query *is* (same sql, connection,
   * timeframe), or null. Two callers: the non-owner gate (only stored queries
   * may run) and result persistence (only a KR's own query may write its
   * value — an owner's ad hoc SQL is answered, never stored).
   */
  const storedKR = (q) => {
    if (!db || !q.krId) return null;
    const row = db.prepare(`
      SELECT kr.id, kr.goal_id, kr.live_config, g.monitor_until, g.client_ids
      FROM key_results kr JOIN goals g ON g.id = kr.goal_id
      WHERE kr.id = ? AND kr.goal_id = ?`).get(q.krId, q.goalId);
    if (!row?.live_config) return null;
    let stored;
    try { stored = JSON.parse(row.live_config); } catch { return null; }
    const same = stored.sql === q.sql && stored.connectionId === q.connectionId
      && (stored.timeframeDays ?? null) === (q.timeframeDays ?? null);
    return same ? row : null;
  };
  const isStoredQuery = (q) => !!storedKR(q);

  /**
   * A result for a KR's own query is a fact about that KR: persist it the way
   * the bridge loop and agent ingest do, or the 5-s change poll hands the
   * browser back the stale row and the value it just showed vanishes (R1 rig,
   * finding 24). Progress stays client-owned.
   */
  const persistResult = (kr, result) => {
    if (result.status === 'ok' && typeof result.current === 'number') {
      applySyncedValue(db, kr, result.current, new Date().toISOString());
    } else {
      db.prepare('UPDATE key_results SET sync_status=?, sync_error=? WHERE id=?')
        .run(result.status || 'error', result.error || 'Sync failed', kr.id);
    }
  };

  // Execute batch of KR queries for live goal syncing
  // Body: { queries: [{ goalId, krIndex, krId, connectionId, sql, binds?, timeframeDays? }] }
  router.post('/kpi/execute-batch', async (req, res) => {
    const { queries } = req.body;
    if (!Array.isArray(queries) || queries.length === 0) {
      return res.status(400).json({ error: 'queries array is required' });
    }

    // Desktop is single-user (no req.user); in cloud modes only owners run ad hoc SQL.
    const adHocAllowed = !cloud || req.user?.role === 'owner';
    const refused = adHocAllowed ? 0 : queries.filter((q) => !isStoredQuery(q)).length;
    auditSql(req, `Executed ${queries.length - refused} live-KR quer${queries.length - refused === 1 ? 'y' : 'ies'}`
      + (refused ? ` (refused ${refused} not matching a stored KR)` : ''));

    const config = loadConfig();
    const CONCURRENCY = 10;
    const results = [];
    const touchedGoals = new Set();

    // Process in batches of CONCURRENCY
    for (let i = 0; i < queries.length; i += CONCURRENCY) {
      const batch = queries.slice(i, i + CONCURRENCY);
      const batchResults = await Promise.allSettled(
        batch.map(async (q) => {
          const { goalId, krIndex, connectionId, sql } = q;
          if (!connectionId || !sql) {
            return { goalId, krIndex, status: 'error', error: 'Missing connectionId or sql' };
          }
          if (!adHocAllowed && !isStoredQuery(q)) {
            return { goalId, krIndex, status: 'error', error: 'Not a stored query — only owners may run ad hoc SQL' };
          }

          const connConfig = config.connections.find(c => c.id === connectionId);
          const result = await core.executeScalarQuery(
            { connConfig, sql, binds: buildBinds(q) },
            { messages: { failed: (err) => {
              console.error(`Batch query failed for goal ${goalId}, KR ${krIndex}:`, err);
              return 'Query execution failed';
            } } },
          );
          const kr = storedKR(q);
          if (kr) {
            persistResult(kr, result);
            touchedGoals.add(kr.goal_id);
          }
          return { goalId, krIndex, ...result };
        })
      );

      batchResults.forEach((result, idx) => {
        results.push(result.status === 'fulfilled' ? result.value : {
          goalId: batch[idx]?.goalId,
          krIndex: batch[idx]?.krIndex,
          status: 'error',
          error: 'Unexpected execution error',
        });
      });
    }

    // Bump touched goals so /api/sync/changes carries the persisted values
    for (const goalId of touchedGoals) {
      db.prepare("UPDATE goals SET updated_at=datetime('now') WHERE id=?").run(goalId);
    }

    res.json({ results });
  });

  // Manual trigger for the bridge-side sync loop (the app's "Sync now")
  router.post('/kpi/sync-now', async (req, res) => {
    if (!syncNow) return res.status(501).json({ error: 'Sync loop not configured' });
    try {
      const result = await syncNow();
      auditSql(req, `Triggered a live-KR sync pass (${result.synced}/${result.total})`);
      res.json({ ok: true, ...result });
    } catch (err) {
      console.error('Manual KR sync failed:', err);
      res.status(500).json({ error: 'Sync failed' });
    }
  });

  // Get KPI history
  router.get('/kpi/history/:id', (req, res) => {
    const history = loadHistory();
    res.json(history[req.params.id] || []);
  });

  // Preset KPI templates (both dialects, filtered by configured connections)
  router.get('/kpi/templates', (req, res) => {
    res.json(getKpiTemplates(loadConfig()));
  });

  return router;
}

module.exports = { createWhatsonRouter, resolveTestConnection, describeConnectionError, sameTarget };
