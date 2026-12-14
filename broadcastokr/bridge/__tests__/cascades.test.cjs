const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const { createDB } = require('../db/connection.cjs');
const { runMigrations } = require('../db/migrate.cjs');
const { createGoalsRouter } = require('../routes/goals.cjs');
const { createTasksRouter } = require('../routes/tasks.cjs');
const { createClientsRouter } = require('../routes/clients.cjs');
const { createUsersRouter } = require('../routes/users.cjs');
const { createTeamsRouter } = require('../routes/teams.cjs');
const { createTemplatesRouter } = require('../routes/templates.cjs');
const { createSyncRouter } = require('../routes/sync.cjs');

// K01 review 2026-12-11: deleting a user, a template or a client, and moving a
// client to another connection, cascaded only in the client store — the bridge
// got the bare parent write. These run the routes against a real migrated
// database and read the result back the way every client does (/api/sync/state).

describe('server-side cascades', () => {
  let db;
  let server;
  let base;
  let actingRole; // set to simulate a signed-in session (cloud) — undefined = desktop

  beforeEach(async () => {
    actingRole = undefined;
    db = createDB(':memory:');
    runMigrations(db, path.join(__dirname, '..', 'migrations'));
    for (const [id, name] of [[1, 'Ann'], [2, 'Bert'], [3, 'Cas']]) {
      db.prepare('INSERT INTO users (id, name, role, av, color, dept, title) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, name, 'owner', name[0], '#000', '', '');
    }
    // Clients bind only to a connection that exists (400 unknown_connection)
    for (const id of ['conn-old', 'conn-new']) {
      db.prepare("INSERT INTO connections (id, name, type, host) VALUES (?, 'PSI', 'oracle', 'db')").run(id);
    }
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { if (actingRole) req.user = { role: actingRole }; next(); });
    app.use('/api/goals', createGoalsRouter(db));
    app.use('/api/tasks', createTasksRouter(db));
    app.use('/api/clients', createClientsRouter(db));
    app.use('/api/users', createUsersRouter(db));
    app.use('/api/teams', createTeamsRouter(db));
    app.use('/api/goal-templates', createTemplatesRouter(db));
    app.use('/api/sync', createSyncRouter(db, ':memory:'));
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterEach(async () => { await new Promise((r) => server.close(r)); db.close(); });

  const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const call = (method, url, body) => fetch(`${base}${url}`, json(method, body));
  const state = async () => (await fetch(`${base}/api/sync/state`)).json();
  const goal = (id, extra = {}) => ({ id, title: id, status: 'behind', progress: 0, owner: 1, channel: 0, period: 'Q3', keyResults: [], ...extra });
  const task = (id, extra = {}) => ({ id, title: id, status: 'todo', priority: 'low', assignee: 1, channel: 0, due: '2026-12-31', taskType: 'task', subtasks: [], ...extra });
  const client = (id, connectionId = '') => ({ id, name: id, connectionId, color: '#000', channels: [] });
  const created = async (method, url, body) => {
    const res = await call(method, url, body);
    assert.ok(res.status < 300, `${method} ${url}: ${res.status} ${await res.text()}`);
  };

  describe('deleting a user', () => {
    beforeEach(async () => {
      await created('POST', '/api/goals', goal('g1', { owner: 2 }));
      await created('POST', '/api/tasks', task('t1', { assignee: 2 }));
    });

    it('was refused by the foreign key; now the goals and tasks move to the chosen user in the same transaction', async () => {
      const before = (await state()).goals.find((g) => g.id === 'g1').version;
      const res = await call('DELETE', '/api/users/2?reassignTo=3');
      assert.equal(res.status, 200, await res.text());
      const s = await state();
      assert.ok(!s.users.some((u) => u.id === 2));
      assert.equal(s.goals.find((g) => g.id === 'g1').owner, 3);
      assert.equal(s.tasks.find((t) => t.id === 't1').assignee, 3);
      assert.ok(s.goals.find((g) => g.id === 'g1').version > before, 'a stale editor must meet a version conflict');
    });

    it('asks who takes over when the user has work and no target was given; refuses a bad target', async () => {
      const ask = await call('DELETE', '/api/users/2');
      assert.equal(ask.status, 409);
      const body = await ask.json();
      assert.equal(body.error, 'user_has_work');
      assert.deepEqual([body.goals, body.tasks], [1, 1]);
      assert.equal((await call('DELETE', '/api/users/2?reassignTo=2')).status, 400);
      assert.equal((await call('DELETE', '/api/users/2?reassignTo=99')).status, 400);
      assert.ok((await state()).users.some((u) => u.id === 2), 'nothing changed');
    });

    it('a user without goals or tasks needs no target', async () => {
      assert.equal((await call('DELETE', '/api/users/3')).status, 200);
    });
  });

  describe('deleting a template', () => {
    beforeEach(async () => {
      await created('POST', '/api/goal-templates', { id: 'tpl1', title: 'Tpl', category: 'General', period: 'Q3', krTemplates: [] });
      await created('POST', '/api/goals', goal('g-a', { templateId: 'tpl1' }));
      await created('POST', '/api/goals', goal('g-b', { templateId: 'tpl1' }));
      await created('POST', '/api/goals', goal('g-other'));
    });

    it('with cascade deletes its goals too (they used to come back at the next poll), and the change feed says so', async () => {
      const since = new Date(Date.now() - 5000).toISOString();
      assert.equal((await call('DELETE', '/api/goal-templates/tpl1?cascade=1')).status, 200);
      const s = await state();
      assert.deepEqual(s.goals.map((g) => g.id), ['g-other']);
      const feed = await (await fetch(`${base}/api/sync/changes?since=${encodeURIComponent(since)}`)).json();
      assert.deepEqual(feed.deletions.goals.sort(), ['g-a', 'g-b']);
    });

    it('without cascade keeps the goals, unlinked', async () => {
      assert.equal((await call('DELETE', '/api/goal-templates/tpl1')).status, 200);
      const s = await state();
      assert.equal(s.goals.length, 3);
      assert.ok(s.goals.every((g) => !g.templateId));
    });

    it('in a signed-in session only an owner may take the goals along', async () => {
      actingRole = 'manager';
      assert.equal((await call('DELETE', '/api/goal-templates/tpl1?cascade=1')).status, 403);
      assert.equal((await state()).goals.length, 3);
      assert.equal((await call('DELETE', '/api/goal-templates/tpl1')).status, 200, 'the manager-grade delete still works');
    });
  });

  describe('deleting a client', () => {
    beforeEach(async () => {
      await created('POST', '/api/clients', client('cl1'));
      await created('POST', '/api/clients', client('cl2'));
      await created('POST', '/api/goal-templates', { id: 'tpl1', title: 'Tpl', category: 'General', period: 'Q3', krTemplates: [] });
      await created('POST', '/api/goals', goal('only-cl1', { clientIds: ['cl1'], templateId: 'tpl1', channelScope: { type: 'selected', channels: [{ clientId: 'cl1', channelId: 'ch1' }] } }));
      await created('POST', '/api/goals', goal('both', { clientIds: ['cl1', 'cl2'] }));
      await created('POST', '/api/tasks', task('task-cl1', { clientIds: ['cl1'] }));
      await created('POST', '/api/tasks', task('task-both', { clientIds: ['cl1', 'cl2'] }));
    });

    it('with cascade deletes what belonged only to it and unlinks the rest', async () => {
      assert.equal((await call('DELETE', '/api/clients/cl1?cascade=1')).status, 200);
      const s = await state();
      assert.deepEqual(s.goals.map((g) => [g.id, g.clientIds]), [['both', ['cl2']]]);
      assert.deepEqual(s.tasks.map((t) => [t.id, t.clientIds]), [['task-both', ['cl2']]]);
    });

    it('without cascade keeps everything; an orphan loses its scope and template link', async () => {
      assert.equal((await call('DELETE', '/api/clients/cl1')).status, 200);
      const s = await state();
      const orphan = s.goals.find((g) => g.id === 'only-cl1');
      assert.equal(orphan.clientIds, undefined);
      assert.equal(orphan.channelScope, undefined);
      assert.equal(orphan.templateId, undefined);
      assert.deepEqual(s.goals.find((g) => g.id === 'both').clientIds, ['cl2']);
      assert.equal(s.tasks.find((t) => t.id === 'task-cl1').clientIds, undefined);
    });
  });

  describe('moving a client to another connection', () => {
    it('rebinds the live KRs of its goals and drops its channels from scopes; other clients are untouched', async () => {
      await created('POST', '/api/clients', client('cl1', 'conn-old'));
      await created('POST', '/api/clients', client('cl2', 'conn-old'));
      const live = (id, connectionId) => ({ id, title: id, start: 0, target: 10, current: 0, progress: 0, status: 'behind',
        liveConfig: { connectionId, sql: 'SELECT 1 AS value', unit: 'n', direction: 'hi' }, syncStatus: 'ok' });
      await created('POST', '/api/goals', goal('g1', {
        clientIds: ['cl1'],
        channelScope: { type: 'selected', channels: [{ clientId: 'cl1', channelId: 'a' }, { clientId: 'cl2', channelId: 'b' }] },
        keyResults: [live('kr-old', 'conn-old'), live('kr-elsewhere', 'conn-x')],
      }));
      await created('POST', '/api/goals', goal('g2', { clientIds: ['cl2'], keyResults: [live('kr-cl2', 'conn-old')] }));
      await created('POST', '/api/tasks', task('t1', { clientIds: ['cl1'], channelScope: { type: 'selected', channels: [{ clientId: 'cl1', channelId: 'a' }] } }));
      const before = (await state()).goals.find((g) => g.id === 'g1').version;

      assert.equal((await call('PUT', '/api/clients/cl1', client('cl1', 'conn-new'))).status, 200);

      const s = await state();
      const g1 = s.goals.find((g) => g.id === 'g1');
      const kr = (g, id) => g.keyResults.find((k) => k.id === id);
      assert.equal(kr(g1, 'kr-old').liveConfig.connectionId, 'conn-new');
      assert.equal(kr(g1, 'kr-old').syncStatus, 'pending');
      assert.equal(kr(g1, 'kr-elsewhere').liveConfig.connectionId, 'conn-x', 'a KR on another connection stays');
      assert.deepEqual(g1.channelScope, { type: 'selected', channels: [{ clientId: 'cl2', channelId: 'b' }] });
      assert.ok(g1.version > before);
      assert.equal(kr(s.goals.find((g) => g.id === 'g2'), 'kr-cl2').liveConfig.connectionId, 'conn-old', 'another client keeps its binding');
      assert.deepEqual(s.tasks.find((t) => t.id === 't1').channelScope, { type: 'all' });
    });

    it('a PUT that keeps the connection changes no goal', async () => {
      await created('POST', '/api/clients', client('cl1', 'conn-old'));
      await created('POST', '/api/goals', goal('g1', { clientIds: ['cl1'] }));
      const before = (await state()).goals[0].version;
      assert.equal((await call('PUT', '/api/clients/cl1', { ...client('cl1', 'conn-old'), name: 'Renamed' })).status, 200);
      assert.equal((await state()).goals[0].version, before);
    });
  });
});
