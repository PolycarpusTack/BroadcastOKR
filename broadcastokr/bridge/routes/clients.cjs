const { createRouter } = require('../utils/router.cjs');
const { isFleetAllowed } = require('../editions.cjs');
const { deleteWithMarker } = require('../syncDeletions.cjs');
const { detachClient, rebindClientConnection } = require('../cascades.cjs');
const { capViolation } = require('../entitlements.cjs');
const { audit } = require('../audit.cjs');

/** Channels licensed across the instance's clients, after this client's write. */
function channelsAfter(db, id, channels) {
  const others = db.prepare('SELECT id, channels FROM clients').all()
    .filter((c) => c.id !== id)
    .reduce((n, c) => { try { return n + (JSON.parse(c.channels || '[]').length || 0); } catch { return n; } }, 0);
  return others + (Array.isArray(channels) ? channels.length : 0);
}

/**
 * A client may only be bound to a connection that exists (review 2026-10-22,
 * "accepted as known"; closed 2026-12-11). Only a *change* is checked: an
 * unchanged value — even one left dangling by older data — and an empty one
 * (unbound) stay writable, so renaming a client never starts failing.
 */
function connectionProblem(db, clientId, connectionId) {
  if (connectionId == null || connectionId === '') return null;
  if (typeof connectionId !== 'string') return 'connectionId must be a string';
  const stored = clientId ? db.prepare('SELECT connection_id FROM clients WHERE id=?').get(clientId) : null;
  if (stored && stored.connection_id === connectionId) return null;
  if (db.prepare('SELECT 1 FROM connections WHERE id=?').get(connectionId)) return null;
  return `unknown connection ${connectionId}; save the connection first or leave the client unbound`;
}

function toClientDTO(row) {
  return {
    id: row.id, name: row.name, connectionId: row.connection_id,
    logo: row.logo || undefined, color: row.color,
    tags: row.tags ? JSON.parse(row.tags) : undefined,
    channels: row.channels ? JSON.parse(row.channels) : [],
    sqlOverrides: row.sql_overrides ? JSON.parse(row.sql_overrides) : undefined,
    monitorUntil: row.monitor_until || undefined,
  };
}

function createClientsRouter(db) {
  const router = createRouter();

  router.get('/', (req, res) => {
    const rows = db.prepare('SELECT * FROM clients ORDER BY name').all();
    res.json(rows.map(toClientDTO));
  });

  router.post('/', (req, res) => {
    const c = req.body;
    // Single-tenant instances are pinned to exactly one client row
    if (!isFleetAllowed) {
      const count = db.prepare('SELECT COUNT(*) AS c FROM clients').get().c;
      if (count >= 1) return res.status(403).json({ error: 'single_tenant' });
    }
    const badConnection = connectionProblem(db, null, c.connectionId);
    if (badConnection) return res.status(400).json({ error: 'unknown_connection', detail: badConnection });
    const overCap = capViolation('channels', channelsAfter(db, c.id, c.channels));
    if (overCap) return res.status(403).json(overCap);
    db.prepare(`INSERT INTO clients (id, name, connection_id, logo, color, tags, channels, sql_overrides, monitor_until)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(c.id, c.name, c.connectionId || '', c.logo || null, c.color,
        c.tags ? JSON.stringify(c.tags) : null,
        JSON.stringify(c.channels || []),
        c.sqlOverrides ? JSON.stringify(c.sqlOverrides) : null,
        c.monitorUntil || null);
    res.status(201).json({ ok: true, id: c.id });
  });

  router.put('/:id', (req, res) => {
    const c = req.body;
    const badConnection = connectionProblem(db, req.params.id, c.connectionId);
    if (badConnection) return res.status(400).json({ error: 'unknown_connection', detail: badConnection });
    const overCap = capViolation('channels', channelsAfter(db, req.params.id, c.channels));
    if (overCap) return res.status(403).json(overCap);
    const before = db.prepare('SELECT name, connection_id, sql_overrides FROM clients WHERE id = ?').get(req.params.id);
    const nextConnectionId = c.connectionId || '';
    db.transaction(() => {
      db.prepare(`UPDATE clients SET name=?, connection_id=?, logo=?, color=?, tags=?, channels=?,
        sql_overrides=?, monitor_until=?, updated_at=datetime('now') WHERE id=?`)
        .run(c.name, nextConnectionId, c.logo || null, c.color,
          c.tags ? JSON.stringify(c.tags) : null,
          JSON.stringify(c.channels || []),
          c.sqlOverrides ? JSON.stringify(c.sqlOverrides) : null,
          c.monitorUntil || null, req.params.id);
      // A new connection: the client's live KRs follow it, and its channels in
      // goal/task scopes (they came from the old database) are dropped
      if (before && before.connection_id !== nextConnectionId) {
        rebindClientConnection(db, req.params.id, before.connection_id, nextConnectionId);
      }
    })();
    // Which database a client's KRs read, and the SQL it substitutes (T9)
    if (before) {
      const nextOverrides = c.sqlOverrides ? JSON.stringify(c.sqlOverrides) : null;
      if (before.connection_id !== nextConnectionId) {
        audit(db, req, `Bound client '${c.name || before.name}' to connection '${c.connectionId || '(none)'}' (was '${before.connection_id || '(none)'}')`);
      }
      if (before.sql_overrides !== nextOverrides) audit(db, req, `Changed the SQL overrides of client '${c.name || before.name}'`);
    }
    res.json({ ok: true });
  });

  router.delete('/:id', (req, res) => {
    if (!isFleetAllowed) {
      const count = db.prepare('SELECT COUNT(*) AS c FROM clients').get().c;
      if (count <= 1) return res.status(403).json({ error: 'single_tenant' });
    }
    // Goals, tasks, users and teams that name the client are unlinked — or,
    // with `?cascade=1`, the goals and tasks that belonged only to it go too
    db.transaction(() => {
      detachClient(db, req.params.id, req.query.cascade === '1');
      deleteWithMarker(db, 'clients', req.params.id);
    })();
    res.json({ ok: true });
  });

  return router;
}

module.exports = { createClientsRouter, connectionProblem };
