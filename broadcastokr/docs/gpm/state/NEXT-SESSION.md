# Pickup Prompt — Next Session

## 2026-12-11 (late) — five PRs waiting on Yannick (paste this block)

We're continuing BroadcastOKR (app in `broadcastokr/`). **Talk to Yannick in plain Dutch.** `CLAUDE.md` is current
on the newest branch (`deps/replace-exceljs`). Nothing below is merged yet; origin/main is still `c8c18d1`.

**Open PRs, merge order:**
1. #7 (`deps/playwright-electron`) → #8 (`feat/safestorage-async`) → #11 (`deps/replace-exceljs`): a chain, each contains the one before.
2. #9 (`fix/deep-link-after-sso`, finding #41) and #10 (`fix/import-hardening`) are independent of everything.
   Expect trivial conflicts in a test file's `require` lines and in CLAUDE.md's test counts: keep both sides, recount.
3. Then Dependabot #1 (TypeScript 6.0.3): checked locally on top of #7/#8, needs no code change; rebase and merge on green CI.
   TypeScript 7 waits for typescript-eslint support (from TS 7.1, beta). #4 closed (types must match Node 22/24).
4. After #7: check that Dependabot closed #2, #3, #5 itself.

**Done late 2026-12-11:**
- #10: clients may only bind to a connection that exists (import and `POST`/`PUT /api/clients`, `400 unknown_connection`;
  unchanged or empty bindings stay writable); imported `history[].actor` must be a plain name (≤ 120, no control/bidi).
- #11: exceljs → `read-excel-file` / `write-excel-file`. Formula cells import as their value (were `[object Object]`).
  Chunk 958 → 145 kB, audit 17 → 12 (only the electron-builder build chain left). Fixtures in
  `src/utils/__tests__/fixtures/` were written by exceljs. Not checked: re-importing a file Excel itself saved
  (Excel opened files read-only in the sandbox) — Yannick to try once by hand.

**Still waiting on Yannick:** the IT request (`C:\whatsOn\IT-REQUEST-2026-10-20.md`, section 5 is the BrOKR staging host) — not sent.

## 2026-12-11 — dependency upkeep, PR #7 (paste this block)

We're continuing BroadcastOKR (app in `broadcastokr/`). **Talk to Yannick in plain Dutch.** `CLAUDE.md` is current.
PR #7 (`deps/playwright-electron`) is **still open on GitHub** (2026-12-11: Yannick thought it was merged; origin/main was `c8c18d1`). PR #8 (`feat/safestorage-async`, base main) contains #7's commits: merge #7 first, then #8 shows only its own.

**Done on 2026-12-11 (PR #7):**
- Playwright 1.60 → 1.66; CI e2e back on `ubuntu-latest`.
- Electron 41 → **45** (41/42 are out of support; only 43–45 get fixes). better-sqlite3 12 → **13 (N-API)**:
  one binary for Node and Electron, no more rebuild dance. Packaged NSIS build smoke-tested with an isolated
  profile; a key sealed by Electron 41 unseals under 45 (desktop updates keep their passwords).
- **Finding #45 (R4) fixed:** owner-only agent files on Windows kept explicit ACL entries for others
  (the Codex sandbox gives `CodexSandboxUsers` read on new `%TEMP%` files). `bridge/utils/secretFile.cjs`
  now removes outsiders by SID and re-checks; `exposure()` checks Windows too.
- `npm update` within ranges + `npm audit fix`: react 19.3.1, morgan, react-router-dom 7.18.7 (3 high),
  cross-spawn 7.1.2 (critical). Bridge lockfile 0 advisories.
- The Codex SQL workbench (`../whats-on-semantic-query-workbench/` + zip) is git-ignored on purpose.

**Next, in order:**
1. PR #7: CI green → Yannick merges. After the merge, Dependabot should close #2, #3, #5 itself; check.
2. Docker host / staging: the IT request (`C:\whatsOn\IT-REQUEST-2026-10-20.md`) is **still not sent** (2026-12-11).
3. **Done 2026-12-11, PR #8 (after #7):** `electron/credentialKey.cjs` on the async `safeStorage` API;
   sync/async blobs interchangeable both ways (41 ↔ 45, Windows). Bridge tests now take OS-assigned ports
   (`helpers/ports.cjs`) and the agent CLI runs async in `agent.test.cjs` (keep-alive `other side closed`).
   Not checked: macOS Keychain / Linux libsecret behaviour of the async API — no such machine here.
4. Decide Dependabot #1 (TypeScript 6 — 7 is out) and #4 (@types/node 25 vs runtime Node 22/24).
5. Backlog: finding #41 (deep link lost right after SSO sign-in); the low review items in
   `plans/2026-10-21-persistence-correctness/evidence.md`.

**Gotchas learned today:**
- Corporate TLS proxy: node downloads (Electron headers, binaries) fail with `SELF_SIGNED_CERT_IN_CHAIN`;
  use `NODE_OPTIONS=--use-system-ca`. Never disable TLS checks.
- Git Bash's `whoami` shadows Windows' — call `System32\whoami.exe` / `icacls.exe` by full path.
- `icacls /restore` needs SeRestorePrivilege; `/save` (read the DACL as SDDL) needs nothing.
- The packaged app only starts its bridge when the renderer asks (`electronAPI.bridgeStart()`); drive it with
  Playwright's `_electron.launch({ executablePath, args: ['--user-data-dir=…'] })` to keep the real profile out.

## 2026-11-26 — local gates merged

We're continuing BroadcastOKR (app in `broadcastokr/`). **Talk to Yannick in plain Dutch.** `CLAUDE.md` is current.
main `a3347cd` (PR #6 merged), CI green on all five jobs, no open branches with unmerged work
(`readiness/r1-local-rig` is old and unmerged on purpose; `release/0.9.0`, `release/0.9.1` kept).

**Done on 2026-11-26 (evidence: `docs/saas/readiness/r1-findings.md` #38–#44, all "local, no container"):**
- A-2-T3 PG / A-2-T4 Oracle read-only acceptance on real drivers. Fixed: Oracle NJS-005 on every
  successful query (on main since 2026-09-07, never released); PG advisory locks surviving the pool.
  Oracle limits (autonomous tx, NEXTVAL, DBMS_LOCK) are guarded by the reader's grants; rule in
  `docs/operations.md` Security Notes.
- B-6 two SSO sessions (`e2e/rig/two-sessions.spec.ts`, `playwright.rig.config.ts`): ≤ 5.2 s.
- R2 drill (`scripts/local-rig/r2-upgrade-restore-drill.mjs`): 0.9.2 → main upgrade and rollback fine.
  Fixed: restores were silently undone by a left-over WAL → graceful shutdown (bridge SIGTERM/SIGINT/IPC,
  Electron over IPC) + runbook deletes `-wal`/`-shm`.
- A-4 part: a fresh `npm ci --omit=dev` install walks the SSO journey; bridge lockfile 5 advisories → 0.
- R4 agent key handling (`agent-data-key`, `encrypt-password`, owner-only files incl. Windows ACL).
- R5 evidence pack (`bash scripts/generate-evidence.sh`, control mapping rows 9–12).
- CI: the e2e job is pinned to `ubuntu-24.04` (Playwright 1.60 has no Chromium for 26.04).

**After the reboot:** the rig does not start by itself unless the logon task exists. Bring it up with
`pwsh -NoProfile -File scripts/local-rig/start-rig.ps1` (run it in the background: it keeps the shell
open). Oracle needs `Start-Service OracleOraDB19Home1TNSListener, OracleServiceLOCAL` (worked without
elevation on 2026-11-26). The rig's tenant0/cockpit app dirs were rebuilt from main today.

**Next, in order:**
1. Docker host / staging: did Yannick send `C:whatsOnIT-REQUEST-2026-10-20.md`? It unblocks the
   A-4-T2/T3 image journey + publication gate, off-machine backups, key recovery, the pen test.
2. Playwright upgrade (then drop the ubuntu-24.04 pin in `.github/workflows/ci.yml`), and
   Electron 41 → 42 (security advisory, major — needs a desktop-build test pass). Close or rebase the
   5 open Dependabot PRs after that (TypeScript 6 is a major too).
3. Backlog: finding #41 (deep link lost right after SSO sign-in); the low review items in
   `plans/2026-10-21-persistence-correctness/evidence.md`.
4. Usage-metrics Oracle script on a real client environment (unchanged, waits for access).

**Gotchas learned today:**
- Port 3421 is taken on this PC ("faye"); tests that spawn a bridge should use random high ports.
- `fork()` from inside `node --test` inherits `--test`: pass `execArgv: []`.
- Vitest's 5 s timeouts flake under load here; rerun before suspecting a change.
- Writing files from a Python heredoc in Git Bash mangles `
` escapes — use the Edit tool or node.

## 2026-10-22 — persistence merged, R4 agent hardening merged (paste this block)

We're continuing BroadcastOKR (app in `broadcastokr/`). **Talk to Yannick in plain Dutch.** `CLAUDE.md` is current.
main `f593105`, CI green, no open branches with unmerged work.

**Done today:**
- Persistence correctness merged (`cbdb068`). The independent review's four fixes are in;
  see `../plans/2026-10-21-persistence-correctness/evidence.md` § Review.
- R4 decisions taken and built (`ADR-2026-10-22-agent-revoke-and-pinning.md`), merged `f593105`:
  - revoke keeps the row;
  - owner purge, not over the operator channel;
  - a 30-day sweep;
  - opt-in SPKI pinning with two slots (`pins`, `caFile`, `agent.cjs pin`, `enroll --pin/--ca-file`).
- Docker host: Yannick chose the IT request. Section 5 was added to `C:\whatsOn\IT-REQUEST-2026-10-20.md`.
  It is still a draft; Yannick sends it.

**Demo databases (read-only for us):**
- PG17 :5433 holds `wonpoc_jp` (master, Jurassic Park names), `wonpoc1..3`, `wonpoc` and
  `wonpoc_jp_prerename`. They belong to Calcar/Experimenta: **never write to them**.
- The r8 cluster on :5434 starts with `rig.py 2026r8 --start-cluster` and is normally down.
- **Connect with `sslmode=disable`**: otherwise psql/psycopg2 hang in the SSL handshake (the server
  has `ssl=off`).
- `wonpoc_jp` is thin for the KPI templates: 2,160 transmissions on 4 channels, 0 live subtitling,
  5 material parts.
- Yannick received five prompts to run in separate sessions:
  - 0: `wonpoc_brokr` as a copy, plus `docs/saas/demo-data/db.py` as the guard;
  - 1: schedule data;
  - 2: usage profiles a/b/c;
  - 3: PG read-only acceptance A-2-T3 with a granted write function;
  - 4: import fixtures.

  Check `docs/saas/demo-data/` for what came back.

**Agreed direction (Yannick, end of 2026-10-22): close the gates locally, without a Docker host.**
Parked mid-question: Yannick still has to say "go" and, for A-2-T4, start Oracle in an elevated shell
(`Start-Service OracleServiceLOCAL, OracleOraDB19Home1TNSListener`). The rig is native and needs no
Docker: `scripts/local-rig/start-rig.ps1` brings up Keycloak 26 :8081, the cockpit :3100 and tenant0
:3101. It was not running on 2026-10-22.

| Gate | Locally | How |
|---|---|---|
| A-2-T3 PG read-only | fully | Disposable DB `brokr_ro_acceptance` on PG17 :5433 (sslmode=disable), never in wonpoc*. A write-capable role, plus a granted write function the scanner cannot see. The bridge's real `pg` driver runs against it. Env-gated bridge test. Drop the DB afterwards |
| A-2-T4 Oracle read-only | fully, once Oracle runs | The same against local Oracle 19c `LOCAL`. No WHATS'ON tables needed |
| B-6 two sessions ≤ 10 s | fully | tenant0 in client mode, real Keycloak OIDC. Playwright signs in as owner and as member; member check-in and a deletion must converge |
| R2 upgrade/restore drill | mostly | A copy of the tenant0 .db from v0.9.2 → main (migrations 011–013), then backup and restore of the .db with measured times. Off-machine backups and key recovery stay staging |
| A-4 fresh-image OIDC | partly | Install the bridge in an empty dir as the Dockerfile does (`npm ci --omit=dev` on its own lockfile) and walk sign-in against Keycloak. This catches F3-class missing deps. The image itself (base, entrypoint) stays open |
| Pen test | no | External; waits for staging |

Order: A-2-T3 and B-6 first (they close fully), then R2 and the A-4 part. Log every result in
`docs/saas/readiness/r1-findings.md` marked "local, no container", so nothing staging-only is
silently treated as closed.

**Next, in order:**
1. The local gates above. If Yannick's prompt 3 already ran in another session, reuse its test
   instead of writing a second one.
2. R4 remainder: agent identity key handling (0600 file plus an optional OS keystore, documented).
   The pen test waits for the Docker host. mTLS comes later.
3. R5 evidence pack (Sonnet-sized): extend `scripts/generate-evidence.sh` with FF-8, the release run,
   the operator channel and now the R4 ADR.
4. Low review items accepted, not fixed (see evidence.md): import `history[].actor` is free text;
   a replace can rewrite the pinned client's `connection_id`; booleans and dates as KR scalars now
   give `error`.

**Gotcha learned today:** a secret-guard hook blocks committing any private key, including test
fixtures. Generate TLS material per test run (see `agent-pinning.test.cjs`).

## 2026-10-21 — persistence correctness

Branch `fix/persistence-correctness`. Read
`../plans/2026-10-21-persistence-correctness/evidence.md` for the implemented contracts,
verification results and outstanding staging gates. Imports now use an owner-only,
transactional, replay-safe bridge operation; goal forms wait for save results;
missing scalars and quoted SQL binds are handled correctly. Browser regressions cover
persistence, refusal/retry, imports and two-desktop-context check-in/deletion convergence.
The June desktop readiness verdict does not establish cloud readiness. Fresh-image
OIDC, real-driver enforcement and authenticated cloud convergence still need staging.
The original usage-metrics and readiness tracks below remain applicable.

## 2026-10-01 — cockpit usage-metrics spike, PARKED until Yannick has remote client access (paste this block)

We're continuing the **usage-metrics track**: the MGX cockpit should measure how each client
uses WHATS'ON (adoption, intensity, module breadth, workflows, platform health) for
customer-success and, later, predictive work. **Internal to Mediagenix only.** Clients never
see these metrics. This track runs beside the readiness work in the 2026-09-07 block below,
which is unchanged. **Talk to Yannick in plain Dutch**: he is a native speaker, and long
English explanations lose him.

Read, in order:
1. `docs/saas/usage-spike/README.md`: findings, the lab, open questions, build findings.
2. `docs/saas/2026-09-04-usage-telemetry-idea.md`: the original idea and its five blockers.

`CLAUDE.md` is current.

**What was done (uncommitted, `docs/saas/usage-spike/`):**
- **Workbench reviewed.** `../whats-on-semantic-query-workbench` is Andrew's Codex
  NL→Oracle-SQL workbench: a full PSI dictionary snapshot plus a draft semantic layer, with
  no runtime. It is a dev-side reference and is **not integrated into BrOKR** (46 MB,
  unvalidated semantics). It is untracked in the repo; don't commit it.
- **Key finding.** WHATS'ON logs its own use:
  - `PSI.T3TMETRIC` has one row per save: user, session, service flag, timestamps bucketed by
    day/hour/minute, change counts, durations. It is indexed on `T3M_TIMESTAMP`.
  - `T3TTABLEMETRIC` lists the tables each save touched, which gives the module.
  - `PSIUSER.USR_LASTLOGONTIME`.
  - 13 status logs.
  - `MGXINSTALLATIONHISTORY` for upgrades.
  - `PSILOGGING.WONCRASHREPORTLOG` for crashes.
- **Lab.** `brokr_usage_lab` on Postgres 17 :5433 holds structure-only copies of the 10 usage
  tables from `wonpoc`, filled with fictional data (180 days) for clients a (active),
  b (declining) and c (single module). `wonpoc` (same server) is Yannick's parallel project's
  dummy WHATS'ON DB: **read-only for us, never write to it**. Local Oracle `LOCAL` no longer
  holds WHATS'ON tables.
- **Metrics.** `metrics.py` holds 17 one-number metrics (`AS value`), each with PG and Oracle
  text.
  - All texts pass `assertReadOnlySelect`.
  - The PG texts ran on the lab and on `wonpoc`, under 1.5 s each, and separate the three
    profiles clearly (`results.json`).
  - **The Oracle texts have never been run.**
- **Remote check script.** `remote_check_oracle.sql` is generated by `build_remote_script.py`.
  It is read-only and has 7 statements: 5 profile statements and 2 metric blocks. It returns
  counts and values only, no user names and no business rows.
  - Why remote: client DBs are up to 150 GB and cannot be loaded locally, so support runs the
    script remotely in DBeaver.

**Decisions taken (Yannick, 2026-10-01):**
- The metric set ships **built into BrOKR with fixed ids** (option 1). Rollout = a BrOKR
  release. It is not pushed from the cockpit: `OPERATOR_ALLOW` stays closed.
- Metrics are an **internal metric class**, hidden from the client's own goal views and
  progress rollups.
- A limited ad-hoc query mode over the operator channel is a *possible later* step, and needs
  a contract clause first.
- Consent framing: Mediagenix support already has DB access, and on-prem clients send full
  dumps. The issue is **purpose** (GDPR), not access. Keep user names out of anything that
  reaches the cockpit.

**Next, in order — when Yannick has access to client environments:**
1. Yannick runs `remote_check_oracle.sql` on 1–2 clients, preferably on acceptance/test, one
   large and one small. He pastes the output. Record the per-statement result; a failed
   statement (missing table or grant) is a finding.
2. Use the output to answer the README's open questions:
   - Is logging on, and what is the retention?
   - What do `T3M_ISSERVICE` and `T3M_APPLICATIONID` mean, and what unit is `T3M_DUR_*`?
   - Is the module prefix map right?
   - Which status ids mean "final"?
   - Is a `PSILOGGING` grant needed?
   Fix `metrics.py`, regenerate the script, and rerun `run_metrics.py`.
3. If the data holds, plan the build as a GPM EPIC:
   - (a) internal-metric class: a flag on goal/template, excluded from Goals/Reports/rollups,
     visible only in the cockpit;
   - (b) built-in usage template set with stable `krTemplateId`s, in `bridge/whatson/templates.cjs`
     or a new preset category;
   - (c) per-tenant on/off in the cockpit;
   - (d) **NULL ≠ 0**: `bridge/whatson/core.cjs:285` does `Number(null)` → 0, so a
     "no data / logging off" result must surface as unavailable;
   - (e) an availability check per tenant: required tables exist and are populated;
   - (f) longer cockpit retention for this class (`shared_metric_history` keeps 100 points);
   - (g) an entitlement carve-out so the metrics don't cost the client a tier.
   Security-boundary parts (a, c, g, the share allowlist) go to Fable 5.1 per the model
   routing below.
4. Later, the predictive step: a daily dimensional usage extract (per module/action type,
   people vs services, user names hashed **in the tenant**) into a long-term store. That is
   the usage slice of WHATS'ON Insights. Don't start it before step 3 is proven.

**Gotchas:**
- psycopg2 `copy_from` quotes `schema.table` as one identifier; use `copy_expert`.
- Generating the lab data takes about 2 minutes.
- Lab rebuild order: `wonpoc_usage_ddl.sql` is already in the folder (or `pg_dump -s` it again from
  `wonpoc`), then run `build_lab_schema.py`, `generate_lab_data.py` and `run_metrics.py`.

## 2026-09-07 (evening) — review remediation shipped; three external gates + the R4 decisions (paste this block)

We're continuing BroadcastOKR (app in `broadcastokr/`). Read, in order: this block,
`docs/gpm/plans/2026-09-07-review-remediation/evidence.md` (what closed, what is pending),
the four ADRs next to it (A1 permission identities, A2 SQL envelope, B1-B3 aggregates + check-in
command, B4 deletion markers), then the "2026-09-04 (later today)" block below for the R4
decisions and rig facts (still true). `CLAUDE.md` is current.

**What happened today:** (1) repository cleanup merged to main (`458a413`): stale docs/orphans
removed, line endings normalised (`.gitattributes`), dead code and copied helpers consolidated,
CLAUDE.md/README/CHANGELOG corrected, WHATS'ON Insights assets gathered under `../whatson-insights/`.
(2) A parallel session produced a seven-finding review (`docs/gpm/plans/2026-09-07-review-remediation/`)
and this session implemented Epic A and Epic B on `fix/review-remediation-a`, merged to main:
F1 role change via `%32`, F5 member task fields, F2 SQL guard bypass, F3 image without
openid-client, F7 partial aggregate writes, F4 lost member check-in, F6 deletions never reaching
clients. Migrations 011 (`checkin_operations`) and 012 (`sync_deletions`) are additive.

**Contracts that changed (do not regress):** check-in is one command (`POST …/check-in` →
authoritative goal, `operationId` replay; the client sends **no** goal PUT after it); goal/task
writes are validated and transactional (`400 invalid_*`, `409 duplicate|kr_owned_by_other_goal`);
`/api/sync/changes` carries `deletions` + `resetRequired`; members may change only task status and
subtask done flags; `parseNumericId` is the one id parser; `sqlEnvelope.cjs` is the SQL validator
and both drivers run read-only transactions; the bridge has its own lockfile and the image uses it.

**Pending, needs infrastructure (record the gate, do not waive):**
1. A-2-T3/T4 — real PostgreSQL 17 + Oracle 19c read-only acceptance on the R1 rig (disposable schema,
   write-capable test account, a granted write function the scanner cannot see). Log in `r1-findings.md`.
2. A-4-T2/T3 — fresh client/cockpit image OIDC journey against a test IdP, then gate publication.
   Needs a Docker host — the same blocker as R2 and the pen test.
3. B-6 — two authenticated browser sessions: member check-in and a deletion converge ≤ 10 s.
4. Rig: restart on the new main (`scripts/local-rig/start-rig.ps1`), hand-walk a member check-in
   on tenant0 and watch the cockpit's fleet board; watch the change poll for `deletions`.

**Model routing:** unchanged from the block below (Fable 5.1 for security boundaries and review,
Opus 5 for specified implementation, Sonnet/Haiku for rig walks and transcription).

**Decisions still to ask Yannick:** the three R4 decisions in the block below (agent revoke default,
certificate pinning, where a Docker host comes from) — the Docker host now also unblocks A-4 and B-6.

**Working discipline:** unchanged. GPM backlog per EPIC, branch per EPIC, commit per story,
suites + lint + build green before each commit, merge `--no-ff`, push, watch CI. The bridge suite is
~240 cases; spawn-heavy files can show `cancelled` under load and pass alone — rerun before believing it.

---

## 2026-09-04 (later today) — R4 residual decisions, then R5; R2 waits for a Docker host (paste this block)

We're continuing BroadcastOKR (app in `broadcastokr/`). Read, in order: this block, then the
"2026-09-04 (evening)" block below it (full R3/R7/R6 detail, rig facts, gotchas — all still
true), `docs/gpm/state/r3-backlog-2026-09-04.md`, `docs/saas/2026-08-31-readiness-plan.md`
§R4/§R5/§R2, `docs/saas/readiness/r1-findings.md` (daily log — day-2 line is Yannick's).
`CLAUDE.md` is current.

**Status:** main `6540e88` (code at `09e3a44`, R3 merge), CI green, working tree clean, no open
branches with unmerged work. Released: `v0.9.2` by CI alone. Readiness: R1 rig on day 2, R3,
R6, R7 DONE; open R4 (hardening residuals), R5 (evidence pack), R2 (fleet ops — needs a Docker
host). Suites: 301 vitest · 206 bridge (205 on Windows) · lint 0 · build green. Rig: cockpit
:3100, tenant0 :3101 (enterprise, caps 10/5/2), Keycloak :8081, agent every 60 s — all running
`09e3a44`; the Startup-folder shortcut brings it back after a reboot (Oracle services need an
elevated `Start-Service` first).

**What to launch first (5 minutes, no decisions needed):**
1. `gh run list --limit 3` — confirm main is still green; `git status` clean.
2. Rig pulse: the three ports listening, `local-rig/tenant0/bridge.out.log` tail shows
   `[agent] local-agent: applied 2 value(s)` within the last minute, no new lines in
   `bridge.err.log`. If anything is down: `scripts/local-rig/start-rig.ps1` (idempotent).
3. R3-3 hand walk on the rig (owner on tenant0 → System Health shows the licence line; cockpit
   → Tenant Zero → "Licence and usage" card). Optional: one restart with
   `BRIDGE_TIER=starter` to see the Goals page degrade, then put enterprise back.
4. Then open the R4 decisions with Yannick (below) before touching code.
5. R6-6 "say which edition this is" is **DONE** (same day): sign-in card, sidebar brand
   (amber for the cockpit) and browser title read "MGX Cockpit" vs "Client · Tenant Zero".
   Rig bundles were rebuilt from the working tree; a hard refresh on :3100 / :3101 shows it.

**Model routing for what remains** (which model should hold which task — pick per task, not per
session):
| Task | Model | Why |
|---|---|---|
| R4 decisions framing (delete-on-revoke default, agent cert pinning vs mTLS, signed-licence residual), the ADR text, and any threat-model reasoning | **Fable 5.1** (this model) | trade-offs with security consequences; one wrong default is expensive |
| R4 implementation once decided (pinning in `agent.cjs`, revoke semantics in `routes/agent.cjs`, tests) | Opus 5 | well-specified, test-first, touches the audited surfaces — needs care, not exploration |
| R5 evidence pack: extend `scripts/generate-evidence.sh` with FF-8 output, the v0.9.2 run, the operator channel; mock questionnaire answers | Sonnet 5 | mechanical assembly from existing artefacts; verify by reading the output |
| Rig walks, log reading, daily-line drafting, `r1-findings.md` rows | Haiku 4.5 or Sonnet 5 | observation and transcription; escalate anything that looks like a defect |
| R2 (manifests, upgrade path, monitoring, restore drill) — **when a Docker host exists** | Opus 5, with Fable 5.1 for the rollback/restore design | infrastructure with real failure modes |
| Code review of any merge before pushing (`/code-review`), and anything that touches `middleware/auth.cjs`, `rbac.cjs`, `entitlements.cjs`, the share allowlist | Fable 5.1 | the security boundaries; every past regression here was a shape mismatch a fast model would wave through |
Subagents: an Explore agent for "where does X live" sweeps; never hand a subagent a git push or
a rig restart.

**Decisions to ask Yannick at pickup (R4):** (a) agent revoke = keep the row and refuse
(today) vs delete the row and its history — recommend keep-and-refuse, with a purge action
after 30 days; (b) certificate pinning on the agent side now (SHA-256 of the instance cert in
`agent-config.json`, refuse on mismatch) — recommend yes, it is the cheap half of mTLS;
(c) where a Docker host for R2 and the pen test can come from (Mediagenix staging? a cloud
VM?) — this is the blocker for the last two EPICs.

---

## 2026-09-04 (evening) — R3 done; next R4 residuals (decisions), R2 needs a Docker host (paste this block)

We're continuing BroadcastOKR (app in `broadcastokr/`). Read, in order:
`docs/gpm/state/r3-backlog-2026-09-04.md` (R3 DONE — tier map, licence carrier, FF-8),
`docs/gpm/state/r7-backlog-2026-09-04.md` (R7 DONE — the release pipeline),
`docs/saas/2026-08-31-readiness-plan.md` §R4, §R5, §R2 (what remains), and
`docs/saas/readiness/r1-findings.md` (37 findings; daily log — day-2 line is Yannick's).
`CLAUDE.md` is current.

**Where we are:** main is `09e3a44`, CI green. Since the last block: **R3** shipped —
licence tiers starter/pro/enterprise and caps (channels, seats = owners+managers, agents) as
plain values in the provisioned env; server-side gates (`403 entitlement` / `entitlement_cap`),
loops start only when licensed, `GET /api/usage` and the cockpit's `GET /api/cockpit/usage`
(invoicing input), UI degrades per tier, FF-8 `entitlements.test.cjs` spawns an instance per
tier. Before that: **R7** (v0.9.2 by CI alone), **R6** complete, **D-3**. Suites: 301 vitest ·
206 bridge (205 on Windows — the `0600` case) · lint 0 · build green. Migrations to 010.

**Readiness plan status:** R1 (rig running, day 2), R3, R6, R7 DONE. Open: **R4** hardening
residuals (agent mTLS/pinning, delete-on-revoke decision, external pen test commissioning,
plus the new residual "signed licence for instances outside Mediagenix's control"), **R5**
compliance evidence pack, **R2** fleet-ops machinery (manifests, upgrade path, monitoring,
restore drill) — **R2 and the pen test need a Docker host / staging**; this PC has none.

**Rig (this PC):** restarted on `09e3a44`; tenant0's `.env` now carries
`BRIDGE_TIER=enterprise` with caps channels 10 / seats 5 / agents 2 (the sharing channel needs
enterprise; the caps make the Licence card and System Health line non-trivial). R3-3's hand
walk is the first step: as owner on tenant0, System Health shows "licence enterprise · caps …";
on the cockpit, Tenant Zero's modal shows "enterprise licence" in the status line and the
"Licence and usage" card. Then flip tenant0 to `BRIDGE_TIER=starter` for one restart and
confirm the Goals page loses the live toggle and Templates, the sync loop line disappears from
the startup banner, and `/api/kpi/execute-batch` answers 403 — then put enterprise back.

**Next — R4 residuals that need no infrastructure (decisions first, ask Yannick):**
1. Delete-on-revoke for agents (both behaviours exist; pick the default, wire it, document it).
2. Agent identity hardening: 0600 file + optional OS keystore; certificate pinning of the
   instance on the agent side (a pinned SHA-256 of the instance's TLS cert in
   `agent-config.json`, refuse on mismatch) is the cheapest real step toward mTLS.
3. Signed licence design note (residual): what the cockpit would sign, how instances verify.
Then **R5** (evidence pack: generate-evidence.sh exists — extend with FF-8 output, the release
run, the operator channel). **R2** waits for a Docker host — raise it with Yannick.

**Parallel:** Yannick installs 0.9.2 on the remote desktop against populated support
databases. Watch findings 16 (thin mode) and 4/15 (channels on a real schema).

**Gotchas (still true):** the assistant's Bash tool collapses a doubled backslash — Edit tool
for those lines; Python scripted edits need `encoding='utf-8'` and per-file line-ending
detection, and each `rep()` writes immediately. Long PowerShell/gh waits go to the background
past the tool timeout — read the output file. `gh api` paths must not start with `/` here.
Fleet route literals go behind `FLEET_IN_BUILD` (FF-1). The full bridge suite now spawns
three extra instances (FF-8) — a spawn-heavy suite printing `not ok` under load passes alone;
rerun before believing it. After a `--no-ff` merge, branch again before the next story.

**Working discipline:** unchanged. GPM backlog per EPIC, branch per EPIC, commit per story,
suites + lint + build green before each commit, merge `--no-ff`, push, watch CI.
