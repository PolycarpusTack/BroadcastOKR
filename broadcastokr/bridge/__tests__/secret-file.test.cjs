/**
 * Owner-only secret files (R4): writeSecretFile/protectFile/exposure.
 * The Windows case reproduces what the Codex sandbox did on 2026-12-11: an
 * explicit (not inherited) read entry for another group on a fresh file.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { writeSecretFile, protectFile, exposure } = require('../utils/secretFile.cjs');
const { assertOwnerOnly, allowSids, USERS } = require('./helpers/ownerOnly.cjs');

const win = process.platform === 'win32';
const icacls = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'brokr-secret-'));

test('writeSecretFile leaves only the owner (and SYSTEM/Administrators on Windows)', () => {
  const file = path.join(tmp(), 'agent-data-key');
  const r = writeSecretFile(file, 'k');
  assert.equal(r.protected, true, r.how);
  assertOwnerOnly(file);
  assert.equal(exposure(file), null);
});

test('an explicit entry for another principal is removed, not just inherited ones', { skip: !win && 'Windows ACL case' }, () => {
  const file = path.join(tmp(), 'agent-identity.json');
  fs.writeFileSync(file, '{}');
  execFileSync(icacls, [file, '/grant', `*${USERS}:R`], { stdio: 'pipe' });
  assert.ok(allowSids(file).sids.includes(USERS), 'setup: Users has an explicit entry');
  assert.match(exposure(file), new RegExp(USERS));

  const r = protectFile(file);
  assert.equal(r.protected, true, r.how);
  assertOwnerOnly(file);
  assert.equal(exposure(file), null);
});

test('exposure names a loose file', { skip: win && 'POSIX mode case' }, () => {
  const file = path.join(tmp(), 'agent-data-key');
  fs.writeFileSync(file, 'k', { mode: 0o644 });
  fs.chmodSync(file, 0o644);
  assert.match(exposure(file), /mode 0644/);
});
