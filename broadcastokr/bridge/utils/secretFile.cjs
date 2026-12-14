/**
 * Files only their owner may read: the agent's identity, its data key and its
 * config (R4, security design review E2).
 *
 * POSIX: written 0600 and chmod-ed again, because `mode` on writeFileSync only
 * applies when the file is created. Windows ignores mode bits, so the file's
 * DACL is made exactly "current user, SYSTEM, Administrators" (`icacls`):
 * inheritance removed, those three granted full control, and every other
 * allow entry removed. The last step matters: software can put an *explicit*
 * entry on new files (on 2026-12-11 the Codex sandbox gave its group read
 * access to every new file in %TEMP%), and `/inheritance:r` leaves explicit
 * entries alone. The DACL is read back afterwards; if anyone else can still
 * read the file, or `icacls` fails, the write still succeeds and the caller
 * gets `protected: false` with the reason, so an operator sees the gap instead
 * of a silent "0600" that NTFS never honoured.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

// Absolute paths: under Git Bash or MSYS a Unix `whoami` shadows the Windows one
const sys32 = (exe) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', exe);

// Well-known SIDs: the names are localised ("SYSTEM", "Administrators"), the SIDs are not
const SYSTEM = 'S-1-5-18';
const ADMINISTRATORS = 'S-1-5-32-544';
// SDDL writes some well-known SIDs as two-letter aliases; icacls wants the SID back
const SDDL_ALIASES = {
  SY: SYSTEM, BA: ADMINISTRATORS, WD: 'S-1-1-0', AU: 'S-1-5-11', BU: 'S-1-5-32-545',
  BG: 'S-1-5-32-546', PU: 'S-1-5-32-547', IU: 'S-1-5-4', AN: 'S-1-5-7', NU: 'S-1-5-2',
  CO: 'S-1-3-0', CG: 'S-1-3-1', OW: 'S-1-3-4', RD: 'S-1-5-32-555', AC: 'S-1-15-2-1',
};

function currentWindowsUser() {
  const { username } = os.userInfo();
  const domain = process.env.USERDOMAIN;
  return domain ? `${domain}\\${username}` : username;
}

let userSid;
/** The current user's SID; the account name can be ambiguous or localised, the SID cannot. */
function currentWindowsUserSid() {
  if (!userSid) {
    const csv = execFileSync(sys32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true });
    const sid = csv.trim().split(',').pop().replace(/"/g, '');
    if (!/^S-1-[\d-]+$/.test(sid)) throw new Error(`whoami returned no SID: ${csv.trim()}`);
    userSid = sid;
  }
  return userSid;
}

/** The file's DACL as SDDL (`D:...`), via `icacls /save`, which needs no privilege. */
function readDacl(file) {
  const out = path.join(os.tmpdir(), `brokr-acl-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  try {
    execFileSync(sys32('icacls.exe'), [file, '/save', out], { stdio: 'pipe', windowsHide: true });
    const sddl = fs.readFileSync(out, 'utf16le').replace(/^\uFEFF/, '').split(/\r?\n/)[1] || '';
    return sddl.slice(Math.max(0, sddl.indexOf('D:')));
  } finally {
    fs.rmSync(out, { force: true });
  }
}

/** SIDs with an allow entry on the file other than the user, SYSTEM and Administrators. */
function outsiders(file) {
  const keep = new Set([SYSTEM, ADMINISTRATORS, currentWindowsUserSid()]);
  const dacl = readDacl(file);
  const found = [...dacl.matchAll(/\((A|OA);[^;()]*;[^;()]*;[^;()]*;[^;()]*;([^;()]+)\)/g)]
    .map((m) => SDDL_ALIASES[m[2]] || m[2]);
  // A DACL that is not protected (no P after D:) still inherits from the folder
  const inherits = !/^D:[A-Z]*P/.test(dacl);
  return { others: [...new Set(found.filter((sid) => !keep.has(sid)))], inherits };
}

function protectFile(file) {
  if (process.platform !== 'win32') {
    fs.chmodSync(file, 0o600);
    return { protected: true, how: 'mode 0600' };
  }
  try {
    const grants = [currentWindowsUserSid(), SYSTEM, ADMINISTRATORS].flatMap((sid) => ['/grant:r', `*${sid}:F`]);
    execFileSync(sys32('icacls.exe'), [file, '/inheritance:r', ...grants], { stdio: 'pipe', windowsHide: true });
    for (const sid of outsiders(file).others) {
      execFileSync(sys32('icacls.exe'), [file, '/remove:g', `*${sid}`], { stdio: 'pipe', windowsHide: true });
    }
    const left = outsiders(file);
    if (left.others.length || left.inherits) {
      return { protected: false, how: `others can still read it: ${left.others.join(', ') || 'inherited entries'}` };
    }
    return { protected: true, how: 'ACL: owner, SYSTEM, Administrators' };
  } catch (err) {
    return { protected: false, how: `icacls failed: ${String(err.stderr || err.message).trim().split('\n')[0]}` };
  }
}

/** Write and restrict a secret file. Created 0600 so it is never briefly world-readable on POSIX. */
function writeSecretFile(file, content) {
  fs.writeFileSync(file, content, { mode: 0o600 });
  return protectFile(file);
}

/** Who else can read it; null when nothing is wrong or it cannot be told. */
function exposure(file) {
  if (process.platform === 'win32') {
    try {
      const { others, inherits } = outsiders(file);
      if (!others.length && !inherits) return null;
      return `ACL allows ${[...others, ...(inherits ? ['inherited entries'] : [])].join(', ')} — restrict it to its owner by hand (icacls)`;
    } catch {
      return null;
    }
  }
  const mode = fs.statSync(file).mode & 0o777;
  return mode & 0o077 ? `mode ${mode.toString(8).padStart(4, '0')} — run: chmod 600 ${file}` : null;
}

module.exports = { writeSecretFile, protectFile, exposure, currentWindowsUser, currentWindowsUserSid };
