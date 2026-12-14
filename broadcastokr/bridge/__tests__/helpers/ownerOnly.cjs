/**
 * "Only the owner can read this file", checked independently of secretFile.cjs.
 *
 * POSIX: mode 0600. Windows: the DACL read back as SDDL is protected (nothing
 * inherited) and has no allow entry beyond the user, SYSTEM and Administrators.
 * It goes by SIDs, not account names: on 2026-12-11 a name check
 * (`includes('Users:')`) tripped over a `CodexSandboxUsers` entry, and the real
 * gap behind it — explicit entries surviving `/inheritance:r` — had gone unseen.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const sys32 = (exe) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', exe);
const USERS = 'S-1-5-32-545';
const ALIAS = { SY: 'S-1-5-18', BA: 'S-1-5-32-544', BU: USERS, WD: 'S-1-1-0', AU: 'S-1-5-11' };

function userSid() {
  const csv = execFileSync(sys32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' });
  return csv.trim().split(',').pop().replace(/"/g, '');
}

/** The file's DACL as SDDL and the SIDs of its allow entries. */
function allowSids(file) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brokr-acl-'));
  try {
    const out = path.join(dir, 'acl');
    execFileSync(sys32('icacls.exe'), [file, '/save', out], { stdio: 'pipe' });
    const sddl = fs.readFileSync(out, 'utf16le').replace(/^\uFEFF/, '').split(/\r?\n/)[1];
    const sids = [...sddl.matchAll(/\((?:A|OA);[^;()]*;[^;()]*;[^;()]*;[^;()]*;([^;()]+)\)/g)]
      .map((m) => ALIAS[m[1]] || m[1]);
    return { sddl, sids };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function assertOwnerOnly(file) {
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600, file);
    return;
  }
  const { sddl, sids } = allowSids(file);
  assert.match(sddl, /^D:[A-Z]*P/, `DACL of ${file} still inherits: ${sddl}`);
  const keep = new Set(['S-1-5-18', 'S-1-5-32-544', userSid()]);
  assert.deepEqual(sids.filter((s) => !keep.has(s)), [], `others can read ${file}: ${sddl}`);
}

module.exports = { assertOwnerOnly, allowSids, USERS };
