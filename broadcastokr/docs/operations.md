# BroadcastOKR Operations Guide

## Deployment

### Docker (recommended)

```bash
cd BroadcastOKR
cp broadcastokr/bridge/.env.example broadcastokr/bridge/.env
# Edit .env: set BRIDGE_API_KEY to a strong random value

docker compose up -d
docker compose logs -f bridge    # Watch logs
```

### Bare Metal

```bash
cd broadcastokr/bridge
cp .env.example .env
# Edit .env: set BRIDGE_API_KEY

npm install --production
node server.cjs
```

## Backup & Restore

### Automatic Backups

The bridge snapshots its database automatically: an online backup at startup
and then daily, to `BRIDGE_BACKUP_DIR` (default: a `backups/` directory next
to the database file; the desktop app uses its user-data directory), pruned to
the newest 14. Snapshots use SQLite's online backup API, so they are consistent
even while writes are happening.

**One snapshot is the whole tenant.** WHATS'ON connections and Dashboard KPI
definitions are rows in the database (since 0.9.2 — before that they lived in
`config.json` and every snapshot was a `.db` + `.config.json` pair). A snapshot
restored on its own brings the goals, tasks, history *and* the connections back.
Old paired snapshots are still pruned as a unit, so a surviving old pair never
loses its config half.

```
broadcastokr-<stamp>.db            the tenant database (goals, tasks, history, connections, KPI definitions)
```

> **The backup directory holds credentials.** The snapshot carries stored
> connection passwords, encrypted exactly as the database holds them (i.e. only
> if `BRIDGE_ENCRYPTION_KEY` is set — see Credentials below). Give the backup
> directory the same protection as the bridge's data directory.

> **A backup is only complete with its key.** The passwords in the snapshot
> decrypt only under the key that wrote them. On a server that is
> `BRIDGE_ENCRYPTION_KEY` — keep it with the backup policy, not in the backup
> directory. On the **desktop app** the key is generated on first run and sealed
> to the Windows/macOS user account (`<userData>/bridge/credential-key`); it
> cannot be copied to another machine or account. A desktop backup restored
> elsewhere comes back with its goals, tasks and connections, and **every
> database password must be re-entered** on the Clients page. The bridge says so
> at startup and the Dashboard's System Health panel shows the count of
> passwords it cannot read — nothing is silently lost, but nothing is silently
> recovered either.

For off-machine copies, ship the whole backup directory elsewhere with a cron
job:

```bash
# Daily copy at 2 AM of the scheduler's paired snapshots
0 2 * * * rsync -a /path/to/backups/ /offsite/broadcastokr-backups/
```

### Manual Backup

```bash
# Via API — a fresh online snapshot, connections included
curl -H "Authorization: Bearer <KEY>" http://bridge:3001/api/sync/backup -o backup.db

# Or copy the file directly (stop the bridge first, or use the API for a consistent .db)
cp bridge/broadcastokr.db backups/broadcastokr-$(date +%Y%m%d).db
```

### Restore

1. Stop the bridge
2. **Delete `broadcastokr.db-wal` and `broadcastokr.db-shm`** next to the database, if they exist,
   or move them aside. A bridge that was killed rather than stopped (a crash, `kill -9`, a Windows
   service stop, a pre-2026-11 build) leaves its write-ahead log behind. SQLite replays that log
   onto whatever `.db` it finds, so a restored snapshot would come back as the state you meant to
   roll away from, with `integrity_check` still saying `ok`. The R2 drill on 2026-11-26 showed
   exactly this (`scripts/local-rig/r2-upgrade-restore-drill.mjs`, r1-findings #42). Since then a
   bridge stopped with SIGTERM/SIGINT, or by the desktop app, closes the database first and leaves
   no WAL behind. Delete the files anyway: you cannot always know how the bridge stopped.
3. Replace `broadcastokr.db` with the snapshot's `.db`. Restoring a pre-0.9.2
   pair: put its `.config.json` at `BRIDGE_CONFIG_PATH` as `config.json` too —
   the first start imports it (see Updating)
4. Make sure the encryption key the snapshot was written under is configured
   (server: `BRIDGE_ENCRYPTION_KEY`; desktop: the same machine and account, or
   plan to re-enter passwords)
5. Start the bridge and read its startup lines: it reports how many stored
   passwords it re-encrypted, left unprotected, or cannot read with the key it has

## Credentials

WHATS'ON connections (and Dashboard KPI definitions) are rows in the tenant
database — `connections` and `kpi_definitions`, migration 007 — so they are
migrated, versioned, backed up and tenant-scoped like everything else. There is
no file to edit by hand; the Clients page and `POST /api/connections` are the
write path. A connection that a client, a live KR or a Dashboard KPI still
names cannot be deleted: the API answers `409 connection_in_use` naming them,
and the operator rebinds first.

Database connection passwords are encrypted at rest with AES-256-GCM, under a key
derived (PBKDF2, 100k iterations) from `BRIDGE_ENCRYPTION_KEY`. `BRIDGE_API_KEY`
is accepted as a fallback so existing desktop installs keep working.

```bash
# Generate one (keep it with your secrets, not in the repo)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

**Without a key:**

| Mode | Behaviour |
|---|---|
| `desktop` | Passwords are stored in the clear. Documented and accepted — single user, single machine. A startup warning names the count. |
| `client` / `cockpit` | `POST /api/connections` refuses a new password with **503**. Existing connections keep working; nothing new is written unprotected. |

Stored ciphertext carries an `enc:v1:` marker, which is what lets the bridge tell
"never encrypted" apart from "encrypted with a key we no longer have". On startup
any unmarked password is re-encrypted in place and the count is logged.

**Upgrading an install that used `BRIDGE_API_KEY` for encryption:** values
written before the marker were encrypted under `BRIDGE_API_KEY`. Keep that
variable set for the first start after adding a dedicated
`BRIDGE_ENCRYPTION_KEY` — the bridge re-wraps the old values under the new key
and logs how many. Without it, the old values are left untouched and reported
as unreadable (they are never re-sealed on a guess), and those passwords must
be re-entered.

**Rotation** is otherwise not automatic. To change the key, re-enter each
connection password after setting the new one. A wrong or missing key fails
loudly rather than handing ciphertext to the database as a password; the count
of unreadable passwords is logged at startup and shown on `/api/health`
(`credentials.unreadable`) and in the Dashboard's System Health panel.

## Identity (OIDC) — client and cockpit modes

Cloud modes fail closed: the bridge refuses to start until `BRIDGE_OIDC_ISSUER`,
`BRIDGE_OIDC_CLIENT_ID`, `BRIDGE_OIDC_CLIENT_SECRET` and `BRIDGE_BASE_URL` are set
(`BRIDGE_INSECURE_NO_AUTH=1` is the screaming escape hatch for tests only).
Authorization Code + PKCE, scope `openid profile email`; the redirect URI to
register at the IdP is `<BRIDGE_BASE_URL>/api/auth/callback`. An `http://` issuer
is accepted (local IdPs); anything real should be `https://`.

**Claims used** (`bridge/sessions.cjs` `upsertSsoUser`): `iss` + `sub` identify the
user; `name` (falling back to `email`) becomes the display name; `email` is stored.
`preferred_username` is not used. Verified against Keycloak 26 on 2026-09-03 with no
mapping changes; Entra is the R1b spot-check.

**Who may sign in** (threat model T4): `BRIDGE_OIDC_ALLOWED_DOMAINS` takes a
comma-separated list of e-mail domains, matched exactly and without case:
`vrt.be` admits `ann@vrt.be`, not `ann@news.vrt.be` (list a subdomain to admit
it). Set it on every client instance before the first sign-in: without it, any
account the IdP accepts becomes a member, and the very first one becomes owner.
When it is unset the bridge warns at startup; a malformed entry stops the bridge.
The check (`bridge/signInPolicy.cjs`) runs on every sign-in, returning users
included, and refuses:
- an address outside the list (`domain_not_allowed`);
- a token without an e-mail (`no_email`);
- an e-mail the IdP marks `email_verified: false` (`email_unverified`).

A refused person gets no user row and no session. They land on the sign-in page
with a one-line reason, and the activity log records `Refused sign-in for
'<address>': <reason>` as `system`. Narrowing the list takes effect at the
restart that applies it: sessions of users outside it end at startup. The domain is
only as good as the IdP's e-mail claim. An IdP that lets users set their own
address without verifying it, and that does not send `email_verified`, defeats the
check. Keycloak realms used for BrOKR keep "verify e-mail" on.

**Roles:** the first SSO sign-in on an instance becomes `owner`; everyone after is
`member` until an owner promotes them (`PUT /api/users/:id`, audited). Sessions are
an httpOnly cookie, 8 h sliding / 7 d absolute; `POST /api/auth/logout` ends one
session only.

**Running an instance:** the bridge only auto-loads `bridge/.env`. Start each
provisioned instance with its own file — `node --env-file=<instance>/.env
bridge/server.cjs` — and read **both** stdout and stderr at startup: the banner is
on stdout, credential warnings on stderr.

## Licence: tiers and caps (R3)

A client instance is licensed by plain values in its `.env`, written by
`provision-instance.mjs --tier starter|pro|enterprise [--cap-channels N]
[--cap-seats N] [--cap-agents N]` and readable on the cockpit through the operator
channel (Tenant modal → "Licence and usage"). Instances run in Mediagenix's cloud,
so the env is operator-controlled; a signed licence is recorded as a residual for
instances outside that control.

| Tier | Includes |
|---|---|
| `starter` | manual key results and check-ins |
| `pro` | + live KRs (bridge and agent), goal templates, connector agents, history and reports |
| `enterprise` | + the Mediagenix sharing channel (fleet board); later Insights AI |

Caps are numbers, independent of the tier; blank means unlimited. **Seats** count
owners and managers — members are viewers and free. **Channels** count across the
instance's client. **Agents** count enrolled, unrevoked agents.

Enforcement is server-side (FF-8): a route outside the tier answers
`403 {error:'entitlement', feature, tier}`; a write past a cap answers
`403 {error:'entitlement_cap', dimension, cap, requested}`. The live-KR sync loop and
the sharing push loop do not start on an instance whose licence lacks them. The UI
reads the tier from `/api/health` and hides the affordances (live toggle, Templates,
sharing, agent enrolment, KPI configuration). `BRIDGE_TIER` unset on a client
instance means enterprise, and the startup banner says so. The desktop edition and
the cockpit are unrestricted.

`GET /api/usage` (owner; the cockpit over the operator channel) reports the tier,
caps, seats (editors / viewers), channels, agents, live and shared KRs, active and
archived goals. `GET /api/cockpit/usage` aggregates every registered tenant with
totals and a per-tier count — the invoicing input.

## Operator channel (cockpit → client instances)

Mediagenix onboards a client on the **cockpit**: binding the instance's WHATS'ON
connection, minting its share token, and enrolling or revoking its connector
agents all happen on the cockpit's Clients page (**Tenant** button on the client
row). The cockpit reaches the instance through the operator channel:

1. `provision-instance.mjs --mode client` writes a `BRIDGE_OPERATOR_TOKEN` into
   the instance's `.env` (a random 32-byte secret; keep it with the instance's
   other secrets).
2. On the cockpit, open the client's **Tenant** modal, enter the instance URL and
   that token, and register. The cockpit stores the token encrypted under its own
   `BRIDGE_ENCRYPTION_KEY` and shows whether the instance answers and accepts it.
3. From then on the modal binds / adds / tests connections *on the tenant*, pulls
   channels, mints the share token (shown once, with the two `.env` lines to put
   on the instance), and mints agent enrolment tokens (shown once, with the exact
   `agent.cjs enroll` command).

What the token can do on the instance is a closed list (`OPERATOR_ALLOW` in
`bridge/middleware/rbac.cjs`): connections, test-connection, channels, the pinned
client's row, and the agents routes. Every other route answers 403; a wrong token
answers 401. Actions are audited on the instance as `Mediagenix operator`. The
instance prints `Operator channel: enabled` at startup when the token is set. To
rotate: change the value in the instance's `.env`, restart it, and re-enter it on
the cockpit (the modal's **Update**). Removing the variable disables the channel.

The channel runs cockpit → instance inside the platform, over TLS. It never
reaches a customer site: agents remain outbound-only and still receive no SQL.

## Connector agent

Runs at the customer site, outbound-only, and pushes numeric scalars to the
instance's `/api/agent/ingest`; SQL never crosses the network. Enrolment:

```bash
# on the instance's Settings page as owner, or on the cockpit's Tenant modal
# (15-minute, single-use token; the UI shows the command below filled in)
# at the site
node bridge/agent.cjs enroll --instance https://<instance> --token <T> --name "site" --dir /etc/brokr-agent
node bridge/agent.cjs run --dir /etc/brokr-agent
```

`agent-config.json` (operator-owned) holds `instanceUrl`, `intervalMs`,
`connections` (same shape as the bridge's, `schema` optional) and `bindings` of
`{ krId, connectionId, sql, timeframeDays? }`. The `krId` must exist on the instance
first — unknown ids come back in the ingest response as `unknown`.

**Secrets at the site** (R4). The first `enroll` generates a random 256-bit data key in
`agent-data-key`. A re-enrolment keeps it, so stored passwords stay readable. Encrypt each
connection password with it, and put the `enc:v1:` output in `agent-config.json`:

```bash
# reads stdin, so the password does not land in shell history or the process list
printf '%s' 'the-password' | node bridge/agent.cjs encrypt-password --dir /etc/brokr-agent
```

- `agent-identity.json` (the agent token), `agent-data-key` and `agent-config.json` are written
  owner-only. On Linux/macOS that is mode 0600. On Windows the file's ACL is replaced: no inherited
  entries, full control for the installing user, SYSTEM and Administrators only. `enroll` warns if it
  could not restrict a file, and `run` warns when the key or identity file has become readable by
  others on POSIX.
- Run the agent as a dedicated service account that owns the directory.
- To keep the key out of the filesystem, set `AGENT_DATA_KEY` in the service's environment from your
  OS keystore or secret manager (systemd credentials, a Windows service secret, Vault). The variable
  overrides the file, and with it set `enroll` writes no key file.
- Back up the key with the agent's config. Without it, every `enc:v1:` password must be encrypted
  again. Plaintext passwords still work, but don't use them.
Oracle uses thick mode when an Oracle client is on PATH, thin mode otherwise;
`ORACLE_CLIENT_DIR` pins a client directory.

**Revoke and purge** (ADR 2026-10-22). Revoke an agent with `DELETE /api/agents/:id`, or
**Revoke** in the agents panel. The token is refused from then on. The row stays as the audit
trail: name, last seen, revoke time. An owner can erase a revoked agent with
`DELETE /api/agents/:id/purge` (**Remove** in the panel); the cockpit's operator channel cannot.
Revoked agents are purged automatically 30 days after revocation.

**Pinning the instance** (optional; ADR 2026-10-22). Add `pins` to `agent-config.json`: one or
two `sha256/<base64>` hashes of the instance certificate's public key (SPKI). The instance URL
must then be `https://`. The CA and host-name checks still run, and the agent refuses an
instance whose key matches no pin before it sends anything. The log names the key it got.
- Read the current pin with `node bridge/agent.cjs pin --instance URL`. Add `--dir DIR --write`
  to store it; the config keeps at most two pins and drops the oldest.
- Hosted tenants get their pin at enrolment: `enroll … --pin sha256/…` pins the enrolment
  itself and writes the pin into the new config.
- `caFile` (a PEM path, relative to the agent directory) adds a trust anchor for instances
  behind a private CA. `enroll` and `pin` take it as `--ca-file PEM`. Re-enrolling into an existing
  directory keeps its connections and bindings and adds the new pin.

**Rotating the instance key with pins set:** before the switch, run `pin --write` against the
new key (staging, or the new certificate served on a second port) so both pins are present.
Switch the instance, check that the agent's next push succeeds, then remove the old pin.

## Log Files

| Location | Content | Rotation |
|----------|---------|----------|
| `bridge/logs/bridge.log` | HTTP request logs | Daily, 30 day retention |
| `%APPDATA%/BroadcastOKR/logs/` | Electron app logs (when configured) | — |

## Troubleshooting

### Bridge won't start

1. Check `.env` exists and `BRIDGE_PORT` is not in use
2. Check `node --version` is 22+
3. Check `npm install` was run in the bridge directory
4. Look at console output for error messages

### Connection test fails

1. Verify host/port/service are correct
2. For Oracle: ensure `ORACLE_CLIENT_DIR` points to Oracle Instant Client
3. For PostgreSQL: ensure the `pg` package is installed
4. Check firewall rules between bridge and database server

### Data migration from localStorage

Migration is automatic: on first connect to a bridge whose database is empty,
the app uploads its local data (users first, then teams, clients, templates,
goals, tasks) before adopting bridge state. If the upload fails, local data is
kept untouched and a toast reports the failure.

Manual fallback (e.g. migrating into a bridge that already has data — the
endpoint only inserts missing rows). The endpoint expects the state slices at
the top level, NOT the persisted `{"state":…,"version":…}` envelope, and must
be addressed at the bridge URL:

1. Open the app, open browser DevTools console
2. Run:
   ```js
   const { state } = JSON.parse(localStorage.getItem('broadcastokr-data'));
   fetch('http://localhost:3001/api/sync/migrate-from-local', {
     method: 'POST',
     headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer <KEY>' },
     body: JSON.stringify(state),
   }).then(r => r.json()).then(console.log)
   ```
3. Verify the response shows correct entity counts

### Bridge database is corrupted

1. Stop the bridge
2. Restore from the latest backup (see Restore above)
3. If no backup exists, delete `broadcastokr.db` — the bridge will recreate it with an empty schema on startup

## Releases (R7)

One tag builds everything. A release is a version-bump commit on `main`
(`package.json` and `bridge/package.json` must both carry the version) followed by
a tag:

```bash
npm version 0.9.2 --no-git-tag-version      # package.json + lockfile
# set the same version in bridge/package.json, commit, then:
git tag v0.9.2 && git push origin v0.9.2
```

`.github/workflows/release.yml` then runs the full suite (and refuses a tag that
does not match the package versions), builds the Windows and Linux desktop
installers, pushes the instance images
`ghcr.io/<owner>/broadcastokr-instance:<version>-client` and `…-cockpit` (also
`latest-client` / `latest-cockpit`), builds the connector-agent bundle
(`brokr-agent-<version>.tgz`: `agent.cjs`, the WHATS'ON core, a manifest with the
DB drivers as optional dependencies, an `npm-shrinkwrap.json` that pins the drivers
to the versions and hashes in `bridge/package-lock.json` — the site installs with
`npm ci` — and a README), and publishes a GitHub Release
with generated notes, the installers and the agent bundle attached, and the image
names in the notes. FF-5 fixtures for a new protocol version are captured in the
same run and land as a pull request.

Locally: `node scripts/build-agent-bundle.mjs` (→ `dist-agent/`),
`node scripts/capture-protocol-fixtures.mjs` (verifies the golden requests against
the working tree), `docker compose build` (uses `broadcastokr/Dockerfile`; args
`EDITION=client|internal`, `MODE=client|cockpit`).

**Desktop update signal:** the desktop edition asks GitHub for the newest release
once a day after its first healthy bridge poll and shows a passive toast plus a
line in the Dashboard's System Health panel. Nothing is downloaded; the operator
installs the new installer over the old one (the first start imports a leftover
`config.json`, see below).

## Updating

### Docker

```bash
docker compose pull
docker compose up -d
```

### Bare Metal

```bash
cd broadcastokr/bridge
git pull
npm install --production
# Restart the service
```

Migrations run automatically on startup — no manual steps needed.

**Upgrading to 0.9.2 or later from an install with `config.json`:** the first
start imports the file's connections and KPI definitions into the database
(existing rows win), records that it did, and renames the file to
`config.json.migrated` — leave it there for one release as your own backup, then
delete it. The import happens once: a `config.json` that appears later is not
read. To see what would be imported without writing anything, start once with
`BRIDGE_CONFIG_IMPORT=dry-run`. Passwords the file held in the clear are sealed
in the same start when `BRIDGE_ENCRYPTION_KEY` is set (see Credentials).

## Security Notes

- `BRIDGE_API_KEY` must be set in production — without it, auth is disabled
- Database passwords in the `connections` table are encrypted when `BRIDGE_ENCRYPTION_KEY` (or the `BRIDGE_API_KEY` fallback) is set
- The bridge only executes SELECT queries against external databases (enforced server-side): a
  scanner refuses anything but one SELECT, and the query runs in a database-enforced read-only
  transaction (ADR-A2)
- **The WHATS'ON account the bridge or agent uses must be a reader, and nothing more.** The read-only
  transaction does not stop everything a granted object can do. On Oracle, a function with
  `PRAGMA AUTONOMOUS_TRANSACTION` writes anyway, `NEXTVAL` advances sequences, and `DBMS_LOCK` locks
  outlive the query. Give the account exactly this:
  - Oracle: `CREATE SESSION` plus `SELECT` on the named tables. No `EXECUTE` on packages or
    functions, no `SELECT` on sequences, no roles, no `ANY` privileges.
  - PostgreSQL: `LOGIN`, `CONNECT`, schema `USAGE`, `SELECT` on the tables. No ownership, and no
    `EXECUTE` on your own write functions.
  - Proven on the rig 2026-11-26 with `bridge/__tests__/{pg,oracle}-readonly-acceptance.test.cjs`
    (env-gated; see the header of each file for the disposable setup).
- CORS origins are configurable — set `BRIDGE_CORS_ORIGINS` to match your deployment
