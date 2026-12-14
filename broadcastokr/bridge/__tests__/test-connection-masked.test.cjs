const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { resolveTestConnection } = require('../routes/whatson.cjs');

// R1 rig, finding 27: a stored connection re-tested from the client carries the
// mask GET /api/connections handed it, and the mask was sent to the database.

const config = { connections: [
  { id: 'c1', name: 'Prod', type: 'postgres', host: 'db', port: 5432, service: 'won', user: 'psi', password: 'enc:v1:ciphertext' },
] };
const saved = { id: 'c1', name: 'Prod', type: 'postgres', host: 'db', port: 5432, service: 'won', user: 'psi' };

describe('resolveTestConnection', () => {
  it('substitutes the stored secret for a masked password when the id is known', () => {
    assert.equal(resolveTestConnection({ ...saved, password: '***' }, config).password, 'enc:v1:ciphertext');
    assert.equal(resolveTestConnection({ ...saved, password: '' }, config).password, 'enc:v1:ciphertext');
    assert.equal(resolveTestConnection(saved, config).password, 'enc:v1:ciphertext');
  });

  it('never overrides a password the caller actually typed', () => {
    assert.equal(resolveTestConnection({ ...saved, password: 'hunter2' }, config).password, 'hunter2');
  });

  it('leaves an unknown id or a form without an id alone (the test then fails honestly)', () => {
    assert.equal(resolveTestConnection({ ...saved, id: 'nope', password: '***' }, config).password, '***');
    const { id, ...form } = saved; void id;
    assert.equal(resolveTestConnection({ ...form, password: '***' }, config).password, '***');
    assert.deepEqual(resolveTestConnection(undefined, config), {});
  });

  it('keeps every other field from the request, not from the store', () => {
    const r = resolveTestConnection({ ...saved, name: 'Renamed', schema: 'other', password: '***' }, config);
    assert.equal(r.name, 'Renamed');
    assert.equal(r.password, 'enc:v1:ciphertext');
  });

  // Threat model 2026-12-11, T2: the stored secret went to whatever host the caller named
  it('withholds the stored secret when the server, port, database, account or type changed', () => {
    for (const change of [{ host: 'attacker.example' }, { port: 6543 }, { service: 'other' }, { user: 'sys' }, { type: 'oracle' }]) {
      const r = resolveTestConnection({ ...saved, ...change, password: '***' }, config);
      assert.equal(r.password, undefined, JSON.stringify(change));
      assert.equal(r.secretWithheld, true, JSON.stringify(change));
    }
  });

  it('treats host case, whitespace and a numeric-vs-string port as the same target', () => {
    const r = resolveTestConnection({ ...saved, host: ' DB ', port: '5432', password: '***' }, config);
    assert.equal(r.password, 'enc:v1:ciphertext');
  });
});
