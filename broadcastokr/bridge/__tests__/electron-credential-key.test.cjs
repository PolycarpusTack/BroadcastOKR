const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadOrCreateCredentialKey } = require('../../electron/credentialKey.cjs');

/**
 * A safeStorage stand-in on the async API (Electron 45+): reversible, switchable
 * off to mimic a missing keyring, and able to ask for a re-seal. The deprecated
 * synchronous calls throw, so a leftover use fails the suite.
 */
function fakeSafeStorage(available = true, { reEncrypt = false } = {}) {
  const gone = (name) => () => { throw new Error(`sync safeStorage.${name} used — removed in Electron 46`); };
  const ss = {
    encryptCalls: 0,
    isEncryptionAvailable: gone('isEncryptionAvailable'),
    encryptString: gone('encryptString'),
    decryptString: gone('decryptString'),
    isAsyncEncryptionAvailable: async () => available,
    encryptStringAsync: async (s) => { ss.encryptCalls += 1; return Buffer.from(`SEALED(${s})`); },
    decryptStringAsync: async (buf) => {
      const m = /^SEALED\((.*)\)$/.exec(buf.toString('utf8'));
      if (!m) throw new Error('not a sealed blob');
      return { result: m[1], shouldReEncrypt: reEncrypt };
    },
  };
  return ss;
}

describe('desktop credential key (review 2026-09-02, F3)', () => {
  let dataDir;
  const keyFile = () => path.join(dataDir, 'credential-key');
  const now = () => new Date('2026-09-02T20:00:00Z');

  beforeEach(() => { dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brokr-key-')); });
  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  it('mints a sealed, self-describing key on first run and reads it back', async () => {
    const ss = fakeSafeStorage(true);
    const first = await loadOrCreateCredentialKey({ dataDir, safeStorage: ss, now });
    assert.equal(first.warning, undefined);
    assert.ok(fs.readFileSync(keyFile(), 'utf8').startsWith('sealed:'));
    const again = await loadOrCreateCredentialKey({ dataDir, safeStorage: ss, now });
    assert.equal(again.key, first.key);
  });

  it('never overwrites a key it cannot unseal — moves it aside and says so', async () => {
    const ss = fakeSafeStorage(true);
    fs.writeFileSync(keyFile(), 'sealed:' + Buffer.from('garbage').toString('base64'));
    const result = await loadOrCreateCredentialKey({ dataDir, safeStorage: ss, now });
    assert.match(result.warning, /could not be unsealed/);
    assert.match(result.warning, /re-entering/);
    const aside = fs.readdirSync(dataDir).find((f) => f.startsWith('credential-key.unreadable-'));
    assert.ok(aside, 'the unreadable file must be preserved under a timestamped name');
    assert.equal(fs.readFileSync(path.join(dataDir, aside), 'utf8'), 'sealed:' + Buffer.from('garbage').toString('base64'));
    // and a fresh, readable key now exists
    assert.equal((await loadOrCreateCredentialKey({ dataDir, safeStorage: ss, now })).key, result.key);
  });

  it('runs on an ephemeral key, leaving the file alone, when the keychain is temporarily unavailable', async () => {
    const before = await loadOrCreateCredentialKey({ dataDir, safeStorage: fakeSafeStorage(true), now });
    const fileBefore = fs.readFileSync(keyFile(), 'utf8');

    const during = await loadOrCreateCredentialKey({ dataDir, safeStorage: fakeSafeStorage(false), now });
    assert.notEqual(during.key, before.key);
    assert.equal(during.persisted, false);
    assert.match(during.warning, /keychain is unavailable/);
    assert.equal(fs.readFileSync(keyFile(), 'utf8'), fileBefore, 'the sealed key must survive the outage');

    const after = await loadOrCreateCredentialKey({ dataDir, safeStorage: fakeSafeStorage(true), now });
    assert.equal(after.key, before.key, 'when the keychain returns, so do the credentials');
  });

  it('upgrades a plain key in place once sealing becomes available, without changing it', async () => {
    const plain = await loadOrCreateCredentialKey({ dataDir, safeStorage: fakeSafeStorage(false), now });
    assert.ok(fs.readFileSync(keyFile(), 'utf8').startsWith('plain:'));
    const sealed = await loadOrCreateCredentialKey({ dataDir, safeStorage: fakeSafeStorage(true), now });
    assert.equal(sealed.key, plain.key);
    assert.ok(fs.readFileSync(keyFile(), 'utf8').startsWith('sealed:'));
  });

  it('reads the pre-marker formats from the first 0.9.0 builds and marks them', async () => {
    const ss = fakeSafeStorage(true);
    fs.writeFileSync(keyFile(), await ss.encryptStringAsync('legacy-sealed-key'));
    assert.equal((await loadOrCreateCredentialKey({ dataDir, safeStorage: ss, now })).key, 'legacy-sealed-key');
    assert.ok(fs.readFileSync(keyFile(), 'utf8').startsWith('sealed:'));

    fs.writeFileSync(keyFile(), 'legacy-plain-key\n');
    assert.equal((await loadOrCreateCredentialKey({ dataDir, safeStorage: fakeSafeStorage(false), now })).key, 'legacy-plain-key');
    assert.ok(fs.readFileSync(keyFile(), 'utf8').startsWith('plain:'));
  });

  it('re-seals the same key when Electron asks for it (rotated key / new security level)', async () => {
    const first = await loadOrCreateCredentialKey({ dataDir, safeStorage: fakeSafeStorage(true), now });
    const ss = fakeSafeStorage(true, { reEncrypt: true });
    const again = await loadOrCreateCredentialKey({ dataDir, safeStorage: ss, now });
    assert.equal(again.key, first.key, 'the key itself never changes');
    assert.equal(again.warning, undefined);
    assert.equal(ss.encryptCalls, 1, 're-sealed once');
    assert.ok(fs.readFileSync(keyFile(), 'utf8').startsWith('sealed:'));
  });

  it('treats a keychain probe that rejects as unavailable', async () => {
    const ss = { ...fakeSafeStorage(true), isAsyncEncryptionAvailable: async () => { throw new Error('no keyring'); } };
    const r = await loadOrCreateCredentialKey({ dataDir, safeStorage: ss, now });
    assert.equal(r.persisted, true);
    assert.ok(fs.readFileSync(keyFile(), 'utf8').startsWith('plain:'));
  });
});
