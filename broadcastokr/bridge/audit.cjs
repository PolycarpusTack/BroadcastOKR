/**
 * Server-side audit emission: the actor comes from the authenticated session
 * (cloud) or is 'operator' (desktop) — never from a request body.
 */
function actorName(db, req) {
  // The cockpit acting over the operator channel (R6-1) — a principal, not a user row
  if (req.user?.operator) return 'Mediagenix operator';
  // Housekeeping the bridge does on its own (e.g. the agent purge sweep)
  if (req.system) return 'system';
  if (req.user?.id) {
    const u = db.prepare('SELECT name FROM users WHERE id = ?').get(req.user.id);
    return u?.name || `user#${req.user.id}`;
  }
  return 'operator';
}

function audit(db, req, text, color = null) {
  try {
    db.prepare('INSERT INTO activity_log (actor, text, color) VALUES (?, ?, ?)')
      .run(actorName(db, req), text, color);
  } catch (err) {
    console.error('audit write failed:', err.message);
  }
}

/**
 * Who changed which query a KR runs, and against which connection (threat
 * model T9, 2026-12-11). The SQL itself is not copied into the log — the row
 * says that it changed, by whom and when; the KR holds the text.
 * `before`: Map krId → stored live_config JSON (or null).
 */
function auditLiveQueryChanges(db, req, goalTitle, before, keyResults) {
  for (const kr of keyResults || []) {
    let old = null;
    try { old = before.get(kr.id) ? JSON.parse(before.get(kr.id)) : null; } catch { old = null; }
    const next = kr.liveConfig || null;
    const label = `KR '${kr.title}' on goal '${goalTitle}'`;
    if (!old && next) audit(db, req, `Made ${label} live on connection '${next.connectionId}'`);
    else if (old && !next) audit(db, req, `Removed the live query of ${label}`);
    else if (old && next) {
      if (old.connectionId !== next.connectionId) audit(db, req, `Moved ${label} from connection '${old.connectionId}' to '${next.connectionId}'`);
      if (old.sql !== next.sql) audit(db, req, `Changed the live query of ${label}`);
    }
  }
}

module.exports = { audit, actorName, auditLiveQueryChanges };
