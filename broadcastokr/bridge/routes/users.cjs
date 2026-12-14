const { createRouter } = require('../utils/router.cjs');
const { audit } = require('../audit.cjs');
const { capViolation, editorCountAfter } = require('../entitlements.cjs');
const { parseNumericId } = require('../utils/ids.cjs');
const { deleteWithMarker } = require('../syncDeletions.cjs');
const { userWorkCount, reassignUserWork } = require('../cascades.cjs');

function toUserDTO(row) {
  return {
    id: row.id, name: row.name, role: row.role, av: row.av, color: row.color,
    dept: row.dept, title: row.title, email: row.email || undefined,
    phone: row.phone || undefined, avatarUrl: row.avatar_url || undefined,
    clientIds: row.client_ids ? JSON.parse(row.client_ids) : undefined,
    skills: row.skills ? JSON.parse(row.skills) : undefined,
  };
}

function createUsersRouter(db) {
  const router = createRouter();

  router.get('/', (req, res) => {
    res.json(db.prepare('SELECT * FROM users ORDER BY id').all().map(toUserDTO));
  });

  router.post('/', (req, res) => {
    const u = req.body;
    // Seats (R3): owners and managers occupy one; members are viewers and free
    const overCap = capViolation('seats', editorCountAfter(db, { id: u.id, role: u.role }));
    if (overCap) return res.status(403).json(overCap);
    db.prepare(`INSERT INTO users (id, name, role, av, color, dept, title, email, phone, avatar_url, client_ids, skills)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(u.id, u.name, u.role, u.av, u.color, u.dept, u.title, u.email || null, u.phone || null,
        u.avatarUrl || null, u.clientIds ? JSON.stringify(u.clientIds) : null, u.skills ? JSON.stringify(u.skills) : null);
    res.status(201).json({ ok: true, id: u.id });
  });

  // ADR-A1 (F1): one identifier for the lookup, the authorisation and the write.
  // The RBAC middleware makes the same decision one layer up; this is the layer
  // that holds if a router or policy shape ever lets a request past it.
  router.put('/:id', (req, res) => {
    const u = req.body;
    if (!u || typeof u !== 'object') return res.status(400).json({ error: 'invalid_body' });
    const id = parseNumericId(req.params.id);
    if (id === null) return res.status(400).json({ error: 'invalid_user_id' });
    const before = db.prepare('SELECT name, role FROM users WHERE id = ?').get(id);
    if (!before) return res.status(404).json({ error: 'User not found' });
    if (u.role && before.role !== u.role) {
      // Cloud sessions carry a role; the desktop API key does not (single-user trust model).
      if (req.user?.role && req.user.role !== 'owner') {
        return res.status(403).json({ error: 'Only owners can change roles' });
      }
      const overCap = capViolation('seats', editorCountAfter(db, { id, role: u.role }));
      if (overCap) return res.status(403).json(overCap);
      audit(db, req, `Changed role of ${before.name}: ${before.role} → ${u.role}`);
    }
    db.prepare(`UPDATE users SET name=?, role=?, av=?, color=?, dept=?, title=?, email=?, phone=?,
      avatar_url=?, client_ids=?, skills=?, updated_at=datetime('now') WHERE id=?`)
      .run(u.name, u.role, u.av, u.color, u.dept, u.title, u.email || null, u.phone || null,
        u.avatarUrl || null, u.clientIds ? JSON.stringify(u.clientIds) : null, u.skills ? JSON.stringify(u.skills) : null,
        id);
    res.json({ ok: true });
  });

  router.delete('/:id', (req, res) => {
    const id = parseNumericId(req.params.id);
    if (id === null) return res.status(400).json({ error: 'invalid_user_id' });
    // An instance without an owner cannot be administered any more
    const target = db.prepare('SELECT role FROM users WHERE id = ?').get(id);
    if (target?.role === 'owner' && db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'owner'").get().n <= 1) {
      return res.status(409).json({ error: 'last_owner', detail: 'This is the only owner. Make someone else owner first.' });
    }
    // Goals and tasks need an owner: they move to `reassignTo` in the same
    // transaction (they used to move only in the client store, and the FK
    // then refused the delete)
    const work = userWorkCount(db, id);
    const hasWork = work.goals + work.tasks > 0;
    const reassignTo = req.query.reassignTo === undefined ? null : parseNumericId(String(req.query.reassignTo));
    if (hasWork) {
      if (reassignTo === null) {
        return res.status(409).json({ error: 'user_has_work', goals: work.goals, tasks: work.tasks,
          detail: `This person owns ${work.goals} goal(s) and ${work.tasks} task(s): choose who takes them over.` });
      }
      if (reassignTo === id || !db.prepare('SELECT 1 FROM users WHERE id = ?').get(reassignTo)) {
        return res.status(400).json({ error: 'invalid_reassign_target' });
      }
    }
    db.transaction(() => {
      if (hasWork) reassignUserWork(db, id, reassignTo);
      // Teams that lose this lead (SET NULL) or member (CASCADE) change shape too
      deleteWithMarker(db, 'users', id, {
        invalidate: [{ table: 'teams', where: 'lead_id = ? OR id IN (SELECT team_id FROM team_members WHERE user_id = ?)', params: [id, id] }],
      });
    })();
    res.json({ ok: true });
  });

  return router;
}

module.exports = { createUsersRouter };
