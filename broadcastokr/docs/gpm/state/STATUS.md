# BroadcastOKR — Status

**Updated:** 2026-12-14. **main:** PRs #7–#22 merged on 2026-12-14 (`2947066`). **Released:** 0.9.3 (2026-12-14, CI, tag on `91c62b8`).
**Mode:** DELIVERY (`mode.md`). The pickup prompt for the next session is `NEXT-SESSION.md`.

## In one paragraph

The product is built: three editions (desktop, client instance, Mediagenix cockpit), live KRs on
WHATS'ON (Oracle/PostgreSQL), templates per client, history and reports, connector agent, licence
tiers, release pipeline. In December 2026 the work was upkeep and hardening:

- dependencies;
- a K01 kit review (seven agents);
- a threat model, of which everything that needs no product decision has been fixed;
- the server-side cascade bug.

All of it was merged on 2026-12-14 (PRs #7–#20, merge commits, CI green on each) and released as
**0.9.3**. The same day T4 (sign-in domain allowlist) was built and merged as #22; it is on main but not
yet in a release. Next: a staging host from IT, and a 0.9.4 tag whenever Yannick wants T4 shipped.

## Merged 2026-12-14

| PR | What |
|---|---|
| #12 | **T1** nested comments / multi-statement in Postgres, **T2** stored password sent to a new host, **T3** manager deletes owner / last owner |
| #13 | deleting users/templates/clients and rebinding a client's connection cascade on the bridge |
| #15 | **T5** cockpit reads owner-only, **T6** agent timestamp/archived goals, **T7** rate limit keyed on live sessions |
| #16 | **T8** KPI poll coalesced, **T9** SQL/binding audit, **T10** tokens https-only without redirects, **T11** CSP/HSTS, **T12** Oracle lib path desktop-only |
| #7 | Electron 45, better-sqlite3 13 (N-API), Playwright 1.66, finding #45 (Windows ACL) |
| #8 | async `safeStorage`; test ports from the OS (`freePort`) |
| #11 | exceljs → read/write-excel-file (exact pins); chunk 958 → 145 kB, audit 17 → 12 |
| #9 | finding #41: deep link survives SSO sign-in |
| #14 | agent bundle ships `npm-shrinkwrap.json`; sites install with `npm ci` |
| #10 | clients bind only to existing connections; history actor validated. Its merge also seeds the connections the cascade and T9 tests bind to |
| #17 | this status, the pickup prompt, doc cleanup |

Conflicts were resolved by keeping both sides: `users.cjs` (last-owner check before work reassignment),
`clients.cjs` (rebind transaction, then the T9 audit lines), `server.cjs` (security headers early, body
parsers after the rate limiter), `agent.test.cjs`, `connections-api.test.cjs`, `r1-findings.md`.

**After that, same day:**
- #18: 0.9.3 CHANGELOG, version bump, CLAUDE.md test counts.
- #19: TypeScript 6.0.3 (replaced Dependabot #1, which would not rebase). Dependabot #2, #3, #5 closed as superseded.
- #20: the first `v0.9.3` run failed both image jobs (`npm ci` in `node:22-slim` tried to compile better-sqlite3 13
  without Python). The Dockerfile now installs with `--ignore-scripts` (better-sqlite3 13 ships `prebuilds/`), and
  CI's `bridge-runtime` job runs in `node:22-slim` with the same command. The tag was moved to the fixed commit;
  the failed run had published nothing.
- #21: STATUS and pickup prompt after the release.
- #22: **T4** domain allowlist (see the threat-model table). CI green on main `2947066`; checked on the local rig
  (`BRIDGE_OIDC_ALLOWED_DOMAINS=brokr.local`, rig Playwright 3/3).

## Threat model 2026-12-11 (K01 kit): where each finding stands

| # | Finding | State |
|---|---|---|
| T1 | SQL envelope: Postgres nested comments + simple-protocol multi-statement | fixed, #12 |
| T2 | Stored DB password reused for a changed host (test-connection / save) | fixed, #12 |
| T3 | Manager could delete an owner; last owner deletable | fixed, #12 |
| T4 | Any account the IdP accepts becomes a member | fixed, #22 (not yet released): `BRIDGE_OIDC_ALLOWED_DOMAINS`, exact domains, no subdomains; unverified e-mail refused; sessions outside the list end at startup; refusals audited. `provision-instance.mjs --allowed-domains` |
| T5 | Cockpit reads (tenant hosts, agents, usage) open to every role | fixed, #15 |
| T6 | Agent ingest: free-form timestamp, archived goals | fixed, #15. **Open:** binding KRs to one agent server-side (migration + UI) |
| T7 | Rate limit bypass with invented cookies; bodies parsed before the limiter | fixed, #15 |
| T8 | `/api/kpi/poll` ran every KPI per session | fixed, #16 |
| T9 | SQL and binding changes not audited | fixed, #16 |
| T10 | Tokens over plain http and across redirects | fixed, #16 |
| T11 | No CSP / frame / HSTS headers | fixed, #16 (checked in Chromium: 7 pages, 0 violations) |
| T12 | `clientDir` from a web request on cloud instances | fixed, #16. Detailed connection errors kept on purpose (they are the diagnostics) |

## Other K01 review results, not yet acted on

- **Architecture:**
  - the store knows HTTP routes;
  - some UI calls `bridgeFetch` directly;
  - the importer requires routes;
  - the history cap lives in three places.
- **Tests:**
  - no cloud-edition E2E in CI;
  - the route contract checks paths only, not bodies;
  - a replayed check-in could roll back;
  - the change-poll loop is untested;
  - pure logic runs under jsdom;
  - CI runs `node --test` directly instead of `run.cjs`.
- **Context:** CLAUDE.md can lose about half its length. Its "Current State" duplicates this file.
- **Dependencies:**
  - oracledb 6 vs current 26 (thick-mode check needed);
  - the Excel libraries have a single maintainer (pinned in #11);
  - no SBOM.

## Waiting on Yannick (not code)

1. **IT request** `C:\whatsOn\IT-REQUEST-2026-10-20.md`, section 5 (BrOKR staging Docker host): **not sent**.
   The host blocks R2 on staging, A-4 (fresh image SSO journey), the pen test and the cloud E2E.
2. **Decision:** T6 (agent ↔ KR binding). T4 is done (#22). Each client instance's `.env` needs
   `BRIDGE_OIDC_ALLOWED_DOMAINS` before its first sign-in; without it the bridge warns and accepts any IdP account.
   Before go-live, check that Entra sends `email` and `email_verified` for the tenant's accounts.
3. **By hand, once:** re-import an `.xlsx` that Excel itself saved (#11). The sandbox could not save from Excel.
4. **Design partner:** there is still no customer on a client instance.
5. **Release:** T4 ships with the next tag (0.9.4): CHANGELOG `[Unreleased]` entry plus version bump first.

## Parked

- **Cockpit usage metrics** (2026-10-01): lab spike done (`docs/saas/usage-spike/README.md`). It waits for
  remote access to a client environment to run `remote_check_oracle.sql`.
- **v1.1:** AI assistance for KR queries (`docs/saas/2026-09-03-query-assist-spike.md`); OKR ideas
  (`okr-ideas-from-dashforge-2026-10-05.md`); PostgreSQL tooling for hosted tenants
  (`docs/saas/2026-10-13-postgres-tooling-hosted-tenants.md`).

## Local environment facts (this PC)

- **Demo databases** on PostgreSQL 17 `:5433` (`wonpoc`, `wonpoc_jp`, …) are **read-only for BrOKR**. Never write to them.
  - `brokr_reader` has SELECT on `wonpoc_jp` schema `psi` (granted 2026-12-11 with Yannick's approval).
  - Disposable `brokr_*` databases may be created and dropped.
- **Desktop dev run:** `npm run electron:dev` does not work in cmd, because `&` runs sequentially. Start Vite and
  `npx electron .` separately.
- **Corporate TLS proxy:** prefix Node downloads with `NODE_OPTIONS=--use-system-ca`. Never disable TLS checks.
- **Untracked on purpose:** `../whats-on-semantic-query-workbench/` and its zip. Never commit them.
- **Bridge suite on Windows:** expect 2 skipped (POSIX-only cases); the agent ACL noise is gone since #7. EBUSY on a `.db` cleanup can still flake.
- **After a reboot:** the local rig (Keycloak, cockpit `:3100`, tenant0 `:3101`) only starts by itself if the logon
  task exists. To bring it up, run `pwsh -NoProfile -File scripts/local-rig/start-rig.ps1` in the background; it
  keeps the shell open. Oracle `LOCAL` needs `Start-Service OracleOraDB19Home1TNSListener, OracleServiceLOCAL`.
- **Test gotchas:**
  - Port 3421 is taken on this PC; bridge tests take OS-assigned ports (`helpers/ports.cjs`, from #8).
  - `fork()` inside `node --test` inherits `--test`; pass `execArgv: []`.
  - Vitest's 5 s timeouts flake under load; rerun before suspecting a change.
- **Driving the packaged app:** it starts its bridge only when the renderer asks. Use Playwright
  `_electron.launch({ executablePath, args: ['--user-data-dir=…'] })` to keep the real profile out.
- **Windows tools under Git Bash:** Git Bash's `whoami` shadows Windows'. Call `System32\whoami.exe` and
  `icacls.exe` by full path.
