/**
 * WHATS'ON access core — the future connector-agent heart (Tier 2).
 * Read-only Oracle/PostgreSQL access: drivers, pools, SQL safety, the unified
 * query runner, dialect helpers, and bind building. No Express, no SQLite.
 */

const { assertReadOnlySelect } = require('./sqlEnvelope.cjs');
const { convertBinds } = require('./sqlBinds.cjs');

// Optional drivers — load what's available
let loadedOracledb;
try { loadedOracledb = require('oracledb'); } catch { loadedOracledb = null; }

let loadedPg;
try { loadedPg = require('pg'); } catch { loadedPg = null; }
// Exported for the callers that only need to know whether a driver is present.
const oracledb = loadedOracledb;
const pg = loadedPg;

// One ceiling for a KR/KPI query, enforced DB-side (callTimeout /
// statement_timeout) so the database cancels runaway queries instead of the
// bridge merely abandoning the promise.
const QUERY_TIMEOUT_MS = 15000;

// ── SQL Safety ──

// ADR-A2 (F2): the scanner in sqlEnvelope.cjs is the validator. This name is
// kept because every caller and test knows it; the SQL that passes here is the
// SQL the driver receives, unchanged.
function assertSelectOnly(sql) {
  assertReadOnlySelect(sql);
}

/** Standard timeframe/custom binds for a KPI or KR definition. */
function buildBinds(kpi) {
  const binds = {};
  const now = new Date();

  if (kpi.timeframeDays) {
    const start = new Date(now);
    start.setDate(start.getDate() - kpi.timeframeDays);
    binds.start_date = start;
    binds.end_date = now;
  }

  if (kpi.binds) {
    Object.assign(binds, kpi.binds);
  }

  return binds;
}

// ── Schema Queries by DB type ──

function getTablesQuery(connConfig) {
  if (connConfig.type === 'postgres') {
    const schema = (connConfig.schema || 'public').toLowerCase();
    return {
      sql: `SELECT table_name AS "TABLE_NAME",
            (SELECT CASE WHEN reltuples < 0 THEN NULL ELSE reltuples::bigint END FROM pg_class WHERE relname = t.table_name) AS "NUM_ROWS"
            FROM information_schema.tables t
            WHERE t.table_schema = $1 AND t.table_type = 'BASE TABLE'
            ORDER BY table_name`,
      params: [schema],
    };
  }
  return {
    sql: `SELECT table_name, num_rows FROM all_tables WHERE owner = :owner ORDER BY table_name`,
    params: { owner: (connConfig.schema || connConfig.user).toUpperCase() },
  };
}

function getColumnsQuery(connConfig, tableName) {
  if (connConfig.type === 'postgres') {
    const schema = (connConfig.schema || 'public').toLowerCase();
    return {
      sql: `SELECT column_name AS "COLUMN_NAME",
            data_type AS "DATA_TYPE",
            COALESCE(character_maximum_length, numeric_precision, 0) AS "DATA_LENGTH"
            FROM information_schema.columns
            WHERE table_schema = $1 AND table_name = $2
            ORDER BY ordinal_position`,
      params: [schema, tableName],
    };
  }
  return {
    sql: `SELECT column_name, data_type, data_length FROM all_tab_columns WHERE owner = :owner AND table_name = :tbl ORDER BY column_id`,
    params: { owner: (connConfig.schema || connConfig.user).toUpperCase(), tbl: tableName },
  };
}

// The newline before the closing parenthesis keeps a trailing line comment in
// the user's SQL from swallowing the wrapper.
function wrapPreviewQuery(connConfig, sql) {
  if (connConfig.type === 'postgres') {
    return `SELECT * FROM (${sql}\n) AS _preview LIMIT 20`;
  }
  return `SELECT * FROM (${sql}\n) WHERE ROWNUM <= 20`;
}

function getTestQuery(connConfig) {
  if (connConfig.type === 'postgres') return 'SELECT 1 AS test';
  return 'SELECT 1 AS test FROM DUAL';
}

/**
 * pg hands back bigint/numeric/count() results as strings to protect precision;
 * for KR scalars and previews that only made the two dialects disagree (R1 rig,
 * finding 14: Oracle 85, Postgres "85"). Numbers that fit a JS number become
 * numbers; anything else — very large integers, text, dates — is left alone.
 * Column names are upper-cased to match Oracle's output.
 */
const NUMERIC_STRING = /^-?\d+(\.\d+)?$/;
function coerceNumeric(val) {
  if (typeof val !== 'string' || !NUMERIC_STRING.test(val)) return val;
  const n = Number(val);
  if (!Number.isFinite(n)) return val;
  if (!val.includes('.') && !Number.isSafeInteger(n)) return val;
  return n;
}
function normalizePgRows(rows) {
  return rows.map((row) => {
    const normalized = {};
    for (const [key, val] of Object.entries(row)) {
      normalized[key.toUpperCase()] = coerceNumeric(val);
    }
    return normalized;
  });
}

/** A missing scalar is not a measured zero; only finite numbers are measurements. */
function scalarResult(rows, messages) {
  if (!rows?.length) return { status: 'no_data', error: messages.noRows };
  const raw = Object.values(rows[0])[0];
  if (raw == null || (typeof raw === 'string' && !raw.trim())) {
    return { status: 'no_data', error: messages.noRows };
  }
  if (typeof raw !== 'number' && typeof raw !== 'string') {
    return { status: 'error', error: messages.notNumeric };
  }
  const value = Number(raw);
  if (!Number.isFinite(value)) return { status: 'error', error: messages.notNumeric };
  return { status: 'ok', current: value };
}

/**
 * Pools + query runner. `decryptPassword` maps a stored (possibly encrypted)
 * password to plaintext — injected so the core stays free of key handling.
 * `drivers` lets a test hand in a fake pg/oracledb and observe the exact
 * statements the lifecycle sends (ADR-A2); production uses the real modules.
 */
/**
 * Where the Oracle client library is loaded from. ORACLE_CLIENT_DIR, set by
 * whoever runs the process, always wins. A connection's own `clientDir` is
 * honoured only where the person editing connections also owns the machine
 * (desktop, and the agent's operator-owned config): on a cloud instance it is
 * a path on the server, chosen by a web request, that a native library is
 * loaded from (threat model T12, 2026-12-11).
 */
function oracleLibDir(connConfig, { connectionClientDir = true } = {}) {
  return process.env.ORACLE_CLIENT_DIR || (connectionClientDir ? connConfig?.clientDir : undefined) || undefined;
}

function createWhatsonCore({ decryptPassword, drivers = {}, connectionClientDir = true }) {
  const oracledb = Object.hasOwn(drivers, 'oracledb') ? drivers.oracledb : loadedOracledb;
  const pg = Object.hasOwn(drivers, 'pg') ? drivers.pg : loadedPg;
  const oraclePools = new Map();
  const pgPools = new Map();

  async function getOraclePool(connConfig) {
    if (!oracledb) throw new Error('oracledb driver not installed. Run: npm install oracledb');
    // Key includes the user: same host/service under different credentials must not share a pool
    const key = `oracle:${connConfig.user}@${connConfig.host}:${connConfig.port}/${connConfig.service}`;
    if (oraclePools.has(key)) return oraclePools.get(key);

    try {
      oracledb.initOracleClient({ libDir: oracleLibDir(connConfig, { connectionClientDir }) });
    } catch { /* already initialized */ }

    const pool = await oracledb.createPool({
      user: connConfig.user,
      password: decryptPassword(connConfig.password),
      connectString: `${connConfig.host}:${connConfig.port}/${connConfig.service}`,
      poolMin: 1,
      poolMax: 4,
      poolIncrement: 1,
    });
    oraclePools.set(key, pool);
    return pool;
  }

  function getPgPool(connConfig) {
    if (!pg) throw new Error('pg driver not installed. Run: npm install pg');
    const key = `pg:${connConfig.user}@${connConfig.host}:${connConfig.port}/${connConfig.service}`;
    if (pgPools.has(key)) return pgPools.get(key);

    const pool = new pg.Pool({
      host: connConfig.host,
      port: connConfig.port,
      database: connConfig.service,
      user: connConfig.user,
      password: decryptPassword(connConfig.password),
      max: 4,
      idleTimeoutMillis: 30000,
      statement_timeout: QUERY_TIMEOUT_MS,
    });
    pgPools.set(key, pool);
    return pool;
  }

  // ADR-A2: the database enforces read-only on the same checked-out
  // connection the query runs on. Oracle: SET TRANSACTION READ ONLY is the
  // first statement of the transaction, ROLLBACK ends it before the connection
  // goes back to the pool. A connection that errored is dropped, not reused.
  async function runOracleQuery(connConfig, sql, binds = {}) {
    const pool = await getOraclePool(connConfig);
    const conn = await pool.getConnection();
    conn.callTimeout = QUERY_TIMEOUT_MS;
    let failed = false;
    try {
      await conn.execute('SET TRANSACTION READ ONLY');
      const result = await conn.execute(sql, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
      return result.rows;
    } catch (err) {
      failed = true;
      throw err;
    } finally {
      try { await conn.rollback(); } catch { /* the transaction may already be gone */ }
      // close(undefined) is NJS-005 on the real driver: pass options only when dropping
      if (failed) await conn.close({ drop: true });
      else await conn.close();
    }
  }

  // PostgreSQL: BEGIN READ ONLY … ROLLBACK on one client from the pool. A
  // failed or cancelled query releases the client with the error so pg
  // destroys it instead of handing a dirty session to the next caller.
  // A session-level advisory lock is the one thing a read-only SELECT can leave
  // behind that ROLLBACK does not undo (found on the real driver, A-2-T3), so a
  // healthy client gives every such lock back before it returns to the pool.
  async function runPgQuery(connConfig, sql, binds = {}) {
    const pool = getPgPool(connConfig);
    // Convert Oracle-style :bind_name to PostgreSQL $1, $2, ... placeholders
    const { text, values } = convertBinds(sql, binds);
    const client = await pool.connect();
    let failed = null;
    try {
      await client.query('BEGIN READ ONLY');
      // Extended protocol even without binds: the simple protocol runs every
      // statement in the text, and a COMMIT inside it would end READ ONLY
      const result = await client.query({ text, values, queryMode: 'extended' });
      await client.query('ROLLBACK');
      await client.query('SELECT pg_advisory_unlock_all()');
      return normalizePgRows(result.rows);
    } catch (err) {
      failed = err;
      try { await client.query('ROLLBACK'); } catch { /* connection may be gone */ }
      throw err;
    } finally {
      client.release(failed || undefined);
    }
  }

  async function runQuery(connConfig, sql, binds = {}) {
    assertSelectOnly(sql);
    if (connConfig.type === 'postgres') {
      return runPgQuery(connConfig, sql, binds);
    }
    return runOracleQuery(connConfig, sql, binds);
  }

  /** runQuery under the standard ceiling; the losing query is also cancelled DB-side. */
  function runQueryWithTimeout(connConfig, sql, binds = {}) {
    let timer;
    return Promise.race([
      runQuery(connConfig, sql, binds),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Query timed out')), QUERY_TIMEOUT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
  }

  /**
   * The one way a KR/KPI definition becomes a number.
   *
   * This contract was copied at three call sites (the bridge sync loop, the
   * execute-batch route, and the connector agent) where the empty-rows, NaN and
   * timeout semantics could drift apart independently. They matter: an empty
   * result must read as `no_data`, never as a fabricated 0, or a KR silently
   * reports "we hit zero" when it means "we measured nothing".
   *
   * `messages` exists because the agent words its failures for a local operator
   * log while the bridge words them for an API response; the structure is the
   * part that must not diverge.
   */
  async function executeScalarQuery({ connConfig, sql, binds }, { messages = {} } = {}) {
    const m = { ...SCALAR_MESSAGES, ...messages };
    if (!connConfig) return { status: 'error', error: m.noConnection };

    try {
      const rows = await runQueryWithTimeout(connConfig, sql, binds);
      return scalarResult(rows, m);
    } catch (err) {
      if (err.message === 'Query timed out') return { status: 'timeout', error: m.timeout };
      // A query the envelope refused is a definition problem the operator can fix — say why.
      if (err.name === 'SqlEnvelopeError') return { status: 'error', error: err.message };
      return { status: 'error', error: m.failed(err) };
    }
  }

  return {
    getOraclePool, getPgPool, runOracleQuery, runPgQuery,
    runQuery, runQueryWithTimeout, executeScalarQuery,
  };
}

/** Bridge-facing wording; failures stay generic (operators read bridge logs). */
const SCALAR_MESSAGES = {
  noConnection: 'Connection not found',
  noRows: 'Query returned no rows',
  notNumeric: 'Query did not return a numeric value',
  timeout: 'Query timed out',
  failed: () => 'Query execution failed',
};

module.exports = {
  normalizePgRows,
  coerceNumeric,
  scalarResult,
  SCALAR_MESSAGES,
  oracledb,
  pg,
  assertSelectOnly,
  buildBinds,
  getTablesQuery,
  getColumnsQuery,
  wrapPreviewQuery,
  getTestQuery,
  createWhatsonCore,
  oracleLibDir,
};
