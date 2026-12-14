/**
 * What a delete or a rebind does to the rows that point at it — done here, in
 * the same transaction as the parent write, because the bridge is the
 * authoritative copy. These used to run only in the client store, which then
 * sent just the parent write: a user who owned goals could not be deleted (FK
 * refused it), goals deleted with their template came back at the next poll,
 * and a client's new connection never reached its live KRs (K01 review
 * 2026-12-11).
 *
 * Every changed goal/task gets version+1 and a fresh updated_at, so the change
 * poll carries the result to every client and a stale editor meets a
 * version_conflict instead of writing the old link back.
 */
const { deleteWithMarker } = require('./syncDeletions.cjs');

const parse = (text) => {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
};
const json = (value) => (value == null ? null : JSON.stringify(value));

const BUMP_GOAL = "UPDATE goals SET version = version + 1, updated_at = datetime('now') WHERE id = ?";

/** Goals or tasks that a user owns / is assigned to. */
function userWorkCount(db, userId) {
  const goals = db.prepare('SELECT COUNT(*) AS n FROM goals WHERE owner = ?').get(userId).n;
  const tasks = db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE assignee = ?').get(userId).n;
  return { goals, tasks };
}

/** Hand a user's goals and tasks to another user (before the user row goes). */
function reassignUserWork(db, fromId, toId) {
  db.prepare("UPDATE goals SET owner = ?, version = version + 1, updated_at = datetime('now') WHERE owner = ?").run(toId, fromId);
  db.prepare("UPDATE tasks SET assignee = ?, version = version + 1, updated_at = datetime('now') WHERE assignee = ?").run(toId, fromId);
}

/** Delete a goal the way DELETE /api/goals/:id does (marker, tasks that lose their goal invalidated). */
function deleteGoal(db, goalId) {
  return deleteWithMarker(db, 'goals', goalId, {
    invalidate: [{ table: 'tasks', where: 'goal_id = ?', params: [goalId] }],
  });
}

/** Goals materialised from a template go with it (the store's "delete goals too"). */
function deleteTemplateGoals(db, templateId) {
  const ids = db.prepare('SELECT id FROM goals WHERE template_id = ?').all(templateId).map((r) => r.id);
  for (const id of ids) deleteGoal(db, id);
  return ids.length;
}

const withoutClientChannels = (scope, clientId) => {
  if (!scope || scope.type !== 'selected' || !Array.isArray(scope.channels)) return { scope, changed: false };
  const channels = scope.channels.filter((ch) => ch?.clientId !== clientId);
  if (channels.length === scope.channels.length) return { scope, changed: false };
  return { scope: channels.length === 0 ? { type: 'all' } : { ...scope, channels }, changed: true };
};

/**
 * A client is deleted: goals and tasks that belonged only to it are deleted
 * when `cascade`, otherwise unlinked (an orphan loses its scope and template
 * link); users and teams forget the client. Mirrors the store's deleteClient.
 */
function detachClient(db, clientId, cascade) {
  const touches = (row) => (parse(row.client_ids) || []).includes(clientId);

  for (const g of db.prepare('SELECT id, client_ids FROM goals WHERE client_ids IS NOT NULL').all().filter(touches)) {
    const remaining = parse(g.client_ids).filter((id) => id !== clientId);
    if (remaining.length === 0 && cascade) { deleteGoal(db, g.id); continue; }
    if (remaining.length === 0) {
      db.prepare("UPDATE goals SET client_ids = NULL, channel_scope = NULL, template_id = NULL, version = version + 1, updated_at = datetime('now') WHERE id = ?").run(g.id);
    } else {
      db.prepare("UPDATE goals SET client_ids = ?, version = version + 1, updated_at = datetime('now') WHERE id = ?").run(json(remaining), g.id);
    }
  }
  for (const t of db.prepare('SELECT id, client_ids FROM tasks WHERE client_ids IS NOT NULL').all().filter(touches)) {
    const remaining = parse(t.client_ids).filter((id) => id !== clientId);
    if (remaining.length === 0 && cascade) { deleteWithMarker(db, 'tasks', t.id); continue; }
    if (remaining.length === 0) {
      db.prepare("UPDATE tasks SET client_ids = NULL, channel_scope = NULL, version = version + 1, updated_at = datetime('now') WHERE id = ?").run(t.id);
    } else {
      db.prepare("UPDATE tasks SET client_ids = ?, version = version + 1, updated_at = datetime('now') WHERE id = ?").run(json(remaining), t.id);
    }
  }
  for (const table of ['users', 'teams']) {
    for (const row of db.prepare(`SELECT id, client_ids FROM ${table} WHERE client_ids IS NOT NULL`).all().filter(touches)) {
      const remaining = parse(row.client_ids).filter((id) => id !== clientId);
      db.prepare(`UPDATE ${table} SET client_ids = ?, updated_at = datetime('now') WHERE id = ?`).run(remaining.length ? json(remaining) : null, row.id);
    }
  }
}

/**
 * A client moved to another connection: its goals' live KRs that used the old
 * connection follow it (and wait for a fresh sync), and channel scopes drop
 * this client's channels, which belonged to the old database. Mirrors the
 * store's updateClient.
 */
function rebindClientConnection(db, clientId, oldConnectionId, newConnectionId) {
  const krUpdate = db.prepare("UPDATE key_results SET live_config = ?, sync_status = 'pending', sync_error = NULL WHERE id = ?");
  const goals = db.prepare('SELECT id, client_ids, channel_scope FROM goals WHERE client_ids IS NOT NULL').all()
    .filter((g) => (parse(g.client_ids) || []).includes(clientId));
  for (const g of goals) {
    let changed = false;
    for (const kr of db.prepare('SELECT id, live_config FROM key_results WHERE goal_id = ?').all(g.id)) {
      const cfg = parse(kr.live_config);
      if (cfg && cfg.connectionId === oldConnectionId) {
        krUpdate.run(json({ ...cfg, connectionId: newConnectionId }), kr.id);
        changed = true;
      }
    }
    const scope = withoutClientChannels(parse(g.channel_scope), clientId);
    if (scope.changed) {
      db.prepare('UPDATE goals SET channel_scope = ? WHERE id = ?').run(json(scope.scope), g.id);
      changed = true;
    }
    if (changed) db.prepare(BUMP_GOAL).run(g.id);
  }
  const tasks = db.prepare('SELECT id, client_ids, channel_scope FROM tasks WHERE client_ids IS NOT NULL').all()
    .filter((t) => (parse(t.client_ids) || []).includes(clientId));
  for (const t of tasks) {
    const scope = withoutClientChannels(parse(t.channel_scope), clientId);
    if (scope.changed) {
      db.prepare("UPDATE tasks SET channel_scope = ?, version = version + 1, updated_at = datetime('now') WHERE id = ?").run(json(scope.scope), t.id);
    }
  }
}

module.exports = { userWorkCount, reassignUserWork, deleteTemplateGoals, detachClient, rebindClientConnection };
