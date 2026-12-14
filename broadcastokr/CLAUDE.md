# BroadcastOKR

## Project Overview
Broadcast Operations OKR Management Platform for VRT/Mediagenix WHATS'ON (PSI) environment. Manages Goals (OKRs), Tasks, KPIs, and Live database-backed Key Results via a bridge service. Multi-client architecture with goal templates materialized per client, historical KR tracking with check-in confidence/notes, monitoring mode, and three-view reporting.

## Tech Stack
- **Frontend**: React 19, TypeScript 5.9, Vite 7, Zustand 5, React Router 7 (HashRouter for Electron)
- **Desktop**: Electron 45 + electron-builder. `electron/credentialKey.cjs` uses only the async `safeStorage` API (the sync calls are gone in 46); blobs are interchangeable with the sync API both ways, so 0.9.x keys open and a rollback still reads new ones (checked on Windows, Electron 41 ↔ 45). `startBridge()` is async and shares one in-flight start
- **Bridge**: Express.js on port 3001 (binds 127.0.0.1 by default; `BRIDGE_HOST=0.0.0.0` to expose — Docker sets it) — read-only Oracle/PostgreSQL proxy + SQLite CRUD/sync layer
- **DB Drivers**: `oracledb` (optional), `pg` (optional) — loaded at runtime
- **Testing**: Vitest + React Testing Library

## Architecture
- `src/` — React app (pages, components, hooks, store, utils, types, constants, styles)
- `bridge/` — Express bridge server (`server.cjs`, `broadcastokr.db` incl. the `connections`/`kpi_definitions` tables, `kpi-history.json`)
- `electron/` — Electron main process (`main.cjs`) + preload (`preload.cjs`)
- Single `useBridge()` hook in `App.tsx` owns all bridge state; props drilled to pages
- Zustand single store for goals, tasks, kpis, clients, goalTemplates, users, teams. `persist` (localStorage) is the offline cache; when the bridge is connected it is authoritative — every mutation writes through (`putVersioned`/`bridgePut`/`bridgePost`) and `_mergeChanges` folds the 5 s change poll back in
- 4 React contexts: AuthContext (roles/permissions), ThemeContext (dark/light), ToastContext, ActivityLogContext

## Pages & Routes
| Route | Page | Purpose |
|-------|------|---------|
| `/dashboard` | DashboardPage | Stats overview, channel health, urgent tasks, live KPI panel |
| `/goals` | GoalsPage | Goal CRUD, KR check-ins, live sync, templates, monitoring |
| `/tasks` | TasksPage | Kanban board (backlog→todo→in_progress→review→done) |
| `/team` | TeamPage | Team members and responsibilities |
| `/reports` | ReportsPage | Tasks tab (stats/compliance) + Client Goals tab (3 report views) |
| `/clients` | ClientsPage | Client CRUD, DB connections, channels, monitoring (cockpit / desktop) |
| `/clients` | ClientSettingsPage | The pinned client's connection, channels and agents (client edition, `!FLEET_IN_BUILD`) |
| `/compare` | ComparePage | Multi-client goal comparison with batch SQL execution |

## Core Domain Types
```
Goal { id, title, status, progress, owner, channel, period, keyResults[], clientIds[], channelScope, templateId, monitorUntil, archived? }
KeyResult { id, title, start, target, current, progress, status, liveConfig?, syncStatus?, syncError?, lastSyncAt?, krTemplateId?, history? }
LiveKRConfig { connectionId, sql, unit, direction, timeframeDays? }
KRHistoryEntry { timestamp, value, confidence?, note?, actor, source: 'check-in'|'sync' }
Task { id, title, description?, status, priority, assignee, channel, due, taskType, subtasks[], clientIds?, channelScope, goalId? }
Client { id, name, connectionId, color, tags?, channels[], sqlOverrides?, monitorUntil? }
GoalTemplate { id, title, category, period, syncIntervalMs?, krTemplates[] }
KRTemplate { id, title, sql, unit, direction, start, target, timeframeDays? }
KPI { name, unit, direction, target, current, trend[] }
```

## Store Actions (src/store/store.ts)
**Goals**: addGoal, setGoals, updateGoal, deleteGoal, checkInKR (with history), setMonitor (goal/client), setPeriodArchived (R6-5: archive/restore every goal of a period)
**Live Sync**: syncLiveKRBatch (monitoring-aware history)
**Tasks**: addTask, setTasks, moveTask, toggleSubtask, addBulkTasks, updateTask, deleteTask
**KPIs**: setKPIs
**Clients**: addClient, updateClient (rebinds live KRs on connection change), deleteClient (cascade option)
**Templates**: addGoalTemplate, updateGoalTemplate, deleteGoalTemplate, materializeTemplate, syncTemplateToGoals (full field propagation)

## Key Patterns
- `structuredClone` for immutable state updates in all store actions
- `goalStatus()` is the single source of truth in `src/utils/colors.ts` (thresholds: >=70% on_track, >=40% at_risk, <40% behind)
- `krProgress()` in `src/utils/progress.ts` is the single source of truth for KR progress — direction-aware (wrong-direction movement clamps to 0, works for lower-is-better KRs) and supports hold-the-line KRs (start === target → 1 only while current holds target)
- `recalcGoal()` helper for DRY progress recalculation from KRs
- Live KR toggle: presence/absence of `liveConfig` on a KeyResult (no separate boolean)
- KR history capped at 100 entries per KR, pruned to 75 via `pruneHistory()` in `src/utils/history.ts`
- Monitoring mode: `monitorUntil` on Goal/Client — when active, every sync writes history entry
- Template materialization: one goal per client, SQL overrides per KR template per client
- Live-KR query entry has three paths that all end in the same editable textarea: a preset (`GET /api/kpi/templates`, filtered by the connection's dialect), the guided builder (`QueryBuilder` → `buildKRQuery`), or hand-written SQL. The AI-assist layer is a decision spike (`docs/saas/2026-09-03-query-assist-spike.md`), not built
- `syncTemplateToGoals` propagates title, start, target, sql, unit, direction, timeframeDays, connectionId
- `updateClient` with connection change rebinds all live KRs and resets syncStatus to 'pending'
- KR edit matching by `kr.id` (not index) to preserve history during reorder/delete
- localStorage quota-exceeded handler: catches QuotaExceededError, dispatches custom event, App.tsx shows toast
- All bridge API calls go through `apiFetch()` in `useBridge.ts`
- **Path shape is a security boundary.** Every path-keyed middleware compares against `canonicalPath(req.path)` (`bridge/middleware/auth.cjs`: lowercase, trailing slashes stripped) and every router comes from `bridge/utils/router.cjs` (strict, case-sensitive). Never compare `req.path` to a literal or a `$`-anchored regex directly — `/API/…` and `…/` used to bypass sign-in and RBAC entirely
- `POST /api/kpi/execute-batch` is `canEdit`, but a non-owner's queries must match the KR's stored `liveConfig` byte-for-byte (`isStoredQuery` in `routes/whatson.cjs`) — only owners run ad hoc SQL. `addGoal`/`updateGoal` return the bridge-write promise so callers sync *after* the write lands
- Credentials: `enc:v1:` marks ciphertext; pre-marker values were written under `BRIDGE_API_KEY`, which `createCredentialCipher` takes as `legacyKey` for the startup rewrap. A value that cannot be read is never rewritten — it is counted as `unreadable`, logged, and exposed on `/api/health` (`credentials.unreadable`) → SystemHealthPanel warning. Desktop key lives in `electron/credentialKey.cjs` (`sealed:`/`plain:` marker; never overwrites an unreadable file)
- Oracle `:named` binds auto-converted to PostgreSQL `$1` positional via `convertBinds()`
- **Licence tiers** (R3, `docs/gpm/state/r3-backlog-2026-09-04.md`): `bridge/editions.cjs` reads `BRIDGE_TIER` (starter/pro/enterprise) and `BRIDGE_CAP_{CHANNELS,SEATS,AGENTS}` — client mode only; desktop and cockpit are enterprise. `middleware/entitlements.cjs` refuses gated routes and goal writes carrying live/shared KRs (`403 entitlement`); caps are checked in the clients/users/agents routers (`403 entitlement_cap`); `bridge/entitlements.cjs` computes usage. `src/editions/entitlements.ts` mirrors `TIER_FEATURES` (pinned by `tierMirror.test.ts`); `useDeployment().entitled(feature)` gates the UI. FF-8 = `entitlements.test.cjs`
- **Period archive** (R6-5): `Goal.archived` (migration 010). Active views read through `activeGoals()` in `src/utils/goals.ts`; archived goals are read-only cards, skipped by the bridge sync loop and the share payload, still in Reports. Goals page: Active/Archived filter, owner "Archive period…" / "Restore period…"
- **Fleet board** (R6-2): the share payload carries `krTemplateId` (an id — titles still never leave a tenant; FF-4's sentinel stands) so the cockpit lines the same template KR up across tenants; `shared_metric_history` keeps the newest 100 points per metric (migration 009); labels are the cockpit's own (`fleet_labels`). UI: `FleetBoard` in Compare (default view in cockpit mode; `src/utils/fleetBoard.ts` builds columns/rows), `FleetMetricsPanel` on the Dashboard links to it
- **Operator channel** (R6-1, `docs/gpm/state/r6-backlog-2026-09-03.md` ST0): a client instance provisioned with `BRIDGE_OPERATOR_TOKEN` accepts it in `X-Operator-Token` as an operator principal (`req.user.operator`, client mode only, checked before the dev escape); `OPERATOR_ALLOW` in `middleware/rbac.cjs` is the closed list it may call; audited as `Mediagenix operator`. The cockpit stores each tenant's URL + token (migration 008, ciphertext) and forwards a fixed set of calls — no generic proxy. UI: `TenantModal` (cockpit Clients page, owner) and `AgentsPanel` (both editions), API in `src/utils/cockpitApi.ts`
- **Connection store is the database** (D-3, `docs/gpm/state/ADR-2026-09-03-connection-store.md`): `connections` + `kpi_definitions` + `bridge_settings` tables (migration 007), behind the unchanged `createConfigStore` interface in `bridge/whatson/store.cjs`. `BRIDGE_CONFIG_PATH` is only the one-time import source (`config.json` → rows → renamed `.migrated`; `BRIDGE_CONFIG_IMPORT=dry-run` to preview). Deleting a referenced connection is refused with `409 connection_in_use` (clients, live KRs and Dashboard KPIs named); `bridgeFetch` treats only `error: 'version_conflict'` 409s as CAS conflicts. Backups are the `.db` alone

## Components Structure
```
components/
  ErrorBoundary.tsx — reload / export-backup recovery
  layout/     — AppShell, Sidebar, Header
  goals/      — GoalCard, CheckInModal, GoalFormFields, GoalFormChannelScope, GoalFormKRList,
                LiveKRConfigPanel (presets · Build it · Write SQL), QueryBuilder (dropdowns → SQL)
  tasks/      — CreateTaskModal, TaskDetailModal, TaskCard, KanbanColumn
  kpi/        — KPIConfigModal (580 lines, extraction candidate), LiveKPIPanel
  templates/  — TemplateForm, TemplateCard, MaterializeModal
  clients/    — ClientModal, ClientRow, ConnectionFields, DeleteConfirmModal, HealthDot,
                TenantModal (cockpit → tenant), AgentsPanel, connectionDraft.ts
  compare/    — FleetBoard (cockpit view of Compare)
  dashboard/  — SystemHealthPanel, FleetMetricsPanel
  team/       — TeamPage's cards, modals and inline member detail
  reports/    — ClientReportView, GoalReportView, KRTemplateReportView,
                HistoryDetail, KRSparkLine, TrendBadge, ConfidenceBadge
  wizard/     — SetupWizard + steps/ (first-run guide), wizardSteps.ts decides which steps apply
  ui/         — Modal, ProgressBar, SparkLine, ChannelBadge, PillBadge, Avatar
  data/       — ImportExportModal
  activity/   — ActivityLog
  dev/        — PersonaPanel (role switcher for desktop/testing)
  toast/      — ToastContainer
  help/       — HelpModal (For Dummies user guide incl. Set It Up), DeveloperGuideModal (O'Reilly-style dev guide; linked from HelpModal)
```

## Utilities (src/utils/)
- `colors.ts` — goalStatus, progressColor, statusIcon, kpiStatus, roleColor
- `progress.ts` — krProgress (direction-aware KR progress, single source of truth)
- `goals.ts` — activeGoals (archived goals leave the operational views)
- `liveSync.ts` — buildLiveKRQueries, mapResultsToKrIds, ExecuteBatchFn (the one execute-batch contract)
- `queryBuilder.ts` — buildKRQuery: deterministic single-value SELECT (count / percent-where / average, optional condition + last-N-days binds) per dialect; identifiers validated, literals escaped; columnKind classifies browser types
- `channelScope.ts` — scoped-channel helpers + assignChannelColors (palette in `constants/channels.ts`)
- `fleetBoard.ts` — fleet board columns/rows, isStale, metricOnTarget (shared with FleetMetricsPanel)
- `cockpitApi.ts` — operator-channel and agents calls (cockpit → tenant, and an instance's own agents)
- `history.ts` — pruneHistory (100 cap, prune to 75)
- `reportHelpers.ts` — computeTrend, computePeriodDelta, computeGoalProgressTimeline
- `dates.ts` — daysUntil, getUrgencyBadge, formatTime, formatTimeAgo, formatUptime, toISODate, formatShortDate, formatDateTime
- `periods.ts` — period labels/options (quarter, half, annual)
- `collections.ts` — toggleInSet, toggleInArray (toggle-style component state)
- `ids.ts` — nextGoalId, nextTaskId
- `safeGet.ts` — safeUser, safeChannel (null-safe lookups)
- `connections.ts` — toConnectionInput (what /api/test-connection expects for a saved connection)
- `styles.ts` — cardStyle, selectStyle, reportSelectStyle (theme-aware); form styles live in `src/styles/formStyles.ts`
- `download.ts` — triggerDownload (dependency-free, also used by ErrorBoundary)
- `importExport.ts` — Excel/CSV/JSON import and export (`read-excel-file` / `write-excel-file`, browser builds; exceljs is gone — `importExportXlsx.test.ts` reads fixtures the old exceljs wrote and round-trips the export)
- `updates.ts` — desktop update check against GitHub Releases
- `logger.ts` — structured frontend logging
- `stressTest.ts` — bulk test data generation (wired to AppShell's dev action)

## Bridge API (bridge/server.cjs)
| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/health` | Status + loaded drivers |
| GET/POST | `/api/config` | Load/save bridge config |
| POST | `/api/test-connection` | Test DB connection |
| POST/GET/DELETE | `/api/connections` | Connection CRUD |
| POST | `/api/tables` | Schema browser |
| POST | `/api/columns` | Column metadata |
| POST | `/api/channels` | Get channels from DB |
| POST | `/api/preview-query` | Execute preview SQL |
| GET/POST/DELETE | `/api/kpis` | KPI definition CRUD |
| POST | `/api/kpi/execute` | Single KPI query |
| GET | `/api/kpi/poll` | Poll all KPIs |
| POST | `/api/kpi/execute-batch` | Batch KR queries |
| GET | `/api/kpi/history/:id` | KPI history |
| GET | `/api/kpi/templates` | KPI SQL templates |
| GET | `/api/sync/state`, `/api/sync/changes?since=` | Full/incremental state for the 5s change poll; `changes` also carries `deletions` per slice (markers from `sync_deletions`, migration 012, 30-day retention — ADR-B4) and `resetRequired` when `since` is older than that, which makes the client reload the snapshot |
| POST | `/api/sync/migrate-from-local` | Upload local state (auto-run on first connect to an empty bridge) |
| CRUD | `/api/goals` (+`/:id/check-in`), `/api/tasks`, `/api/clients`, `/api/users`, `/api/teams`, `/api/goal-templates` | SQLite-backed entity CRUD (bridge/routes/*.cjs) |
| GET/PUT | `/api/cockpit/tenants` (+`/:clientId`, `/:clientId/status`) | Cockpit tenant registry: instance URL + operator token (encrypted), reachability probe |
| * | `/api/cockpit/tenants/:clientId/{connections,test-connection,binding,channels,agents}` | Operator channel: forwarded to the tenant with its `X-Operator-Token` (bridge/routes/cockpit.cjs) |
| GET/PUT | `/api/cockpit/metrics`, `/api/cockpit/fleet-labels/:key` | Fleet board data (tenants × shared KRs with `krTemplateId`, resolved `label`, last 30 history points) and the cockpit's own column labels (`tpl:<krTemplateId>` / `kr:<tenant>:<krId>`) |
| GET/POST/DELETE | `/api/agents` (+`/enrol-token`, `/:id`, `/:id/purge`) | Connector-agent ops surface (owner); revoke keeps the row, purge erases a revoked one (not over the operator channel), revoked rows go after 30 days (ADR 2026-10-22); `/api/agent/*` is the machine surface |
| GET | `/api/usage`, `/api/cockpit/usage`, `/api/cockpit/tenants/:clientId/usage` | Licence tier, caps and what the instance holds (R3); the cockpit aggregate is the invoicing input |

All SQL execution is SELECT-only (enforced at bridge level: `bridge/whatson/sqlEnvelope.cjs` scanner + driver-side read-only transactions, ADR-A2). Check-in semantics (ADR-B3, F4): `POST /api/goals/:id/check-in` is one command — history row + `current_val` (manual KR; a live KR keeps its synced value) + goal `version`/`updated_at` in one transaction, attributed to the session in cloud modes, idempotent per `operationId` (24 h). It answers with the authoritative goal; the client merges it and sends **no** structural PUT. Progress/status stay client-computed (`krProgress`) and every client recomputes them on merge. Goal and task writes are validated first and commit as one aggregate (ADR-B1, F7): `400 invalid_goal|invalid_task`, `409 duplicate|kr_owned_by_other_goal|version_conflict`. Bridge timestamps are sqlite `datetime('now')` format (UTC, no 'T'); `/api/sync/changes` normalizes the ISO `since` before comparing.

## Auth & Permissions
Desktop edition: the bridge checks a bearer API key (`BRIDGE_API_KEY`; none = dev mode) and the UI switches personas locally (PersonaPanel). Cloud editions (client, cockpit): identity comes from the bridge session (OIDC via `bridge/routes/auth.cjs`, cookie `brokr_session`; who may sign in is `BRIDGE_OIDC_ALLOWED_DOMAINS`, `bridge/signInPolicy.cjs`, T4) and every route is gated server-side by `middleware/rbac.cjs`; the operator token and the agent/share tokens are separate principals (see Key Patterns). Three roles:
- **Owner**: full CRUD + assign + check-in + status + reports
- **Manager**: create/edit (no delete) + assign + check-in + status + reports
- **Member**: check-in + status only

## Code Conventions
- No default exports except `App.tsx`
- Inline styles (no CSS modules) — theme object passed as prop
- Font families: Space Grotesk (headings), IBM Plex Sans (body), JetBrains Mono (code)
- Brand color: `#3805E3` (use `PRIMARY_COLOR` constant)
- Constants in `src/constants/config.ts`, shared form styles in `src/styles/formStyles.ts`

## Testing
- `npm test` — 356 tests across 69 test files (vitest; not on PATH, use the npm script)
- `npm run test:bridge` — 372 bridge tests (node --test via `bridge/__tests__/run.cjs`, which isolates config/history paths and blanks any dev keys), including `route-contract.test.cjs` which walks every `/api/*` literal in `src/` against the mounted bridge routes — frontend↔bridge path drift fails CI — and `ff9-policy-coverage.test.cjs` (every WHATS'ON-router route has a POLICY entry, and the entry survives the path shapes Express accepts). On Windows expect 370 pass + 2 skipped (the SIGTERM case of `graceful-shutdown.test.cjs` — the IPC case runs everywhere — and the POSIX-mode case of `secret-file.test.cjs`); owner-only agent files are checked as 0600 on POSIX and on Windows by SID from the DACL read back as SDDL (`helpers/ownerOnly.cjs`, never by account name). Suites get their bridge ports from `helpers/ports.cjs` `freePort()` (the OS picks; fixed ranges hit Postgres on 5432/5433/5437 here and overlapped between suites). Don't block the test's event loop while a fetch connection is idle (`execFileSync` of a slow CLI): the bridge closes the keep-alive socket and the next fetch fails with `UND_ERR_SOCKET other side closed` — spawn async instead (`runCli` in `agent.test.cjs`). Test cleanups use `rmSync(..., { maxRetries })`: a just-killed bridge still holds its `.db` for a moment on Windows (EBUSY). `pg-readonly-acceptance` / `oracle-readonly-acceptance` skip unless `BRIDGE_RO_ACCEPTANCE_PG` / `_ORA` point at disposable accounts (headers say how). `npx playwright test --config playwright.rig.config.ts` runs `e2e/rig/` (B-6, two SSO sessions) against the running local rig; CI's config ignores it. Vitest timeouts (5 s) flake under load on this PC — rerun before suspecting a change. `agent-pinning.test.cjs` makes throwaway certificates with `openssl` per run (skipped with a reason when it is absent); never commit key fixtures — a secret-guard hook blocks them
- `npm run lint` — 0 errors, gated in CI
- `better-sqlite3` 13 is N-API: one binary loads under system Node and Electron alike (checked 2026-12-11 on Electron 45), so the old "one runtime at a time" dance is gone. `rebuild:node`/`rebuild:electron` still exist and are harmless; `electron:build*` keeps its forced rebuild. Stop any running bridge/agent before a rebuild (`scripts/local-rig/start-rig.ps1 -Stop`) — a loaded `better_sqlite3.node` makes it fail with EPERM. better-sqlite3 12 does not compile against Electron 45's V8
- Behind the corporate TLS proxy, downloads by node tooling (Electron headers for a rebuild, Electron binaries) fail with `SELF_SIGNED_CERT_IN_CHAIN`: prefix the command with `NODE_OPTIONS=--use-system-ca` (trusts the Windows store; never turn TLS checks off)
- `npm run build` — must pass before committing (`tsc -b` catches noUnusedLocals errors that plain `tsc --noEmit` misses)
- Key test files: `store.test.ts` (core actions), `history.test.ts` (checkInKR, setMonitor, monitoring sync), `clients.test.ts` (client CRUD, templates, materialization), `progress.test.ts` (krProgress direction/hold-the-line)

## Build
- `npx vite build` — production web build to `dist/`
- `npm run electron:build` — Electron packaged app
- `npm run bridge` — Start Express bridge on localhost:3001
- `node scripts/build-agent-bundle.mjs` — connector-agent tarball (`dist-agent/`, require graph checked); `node scripts/capture-protocol-fixtures.mjs` — FF-5 verify/capture; `Dockerfile` — instance image (`EDITION`, `MODE` args); `../.github/workflows/release.yml` — one `v*` tag → installers + GHCR images + agent bundle + GitHub Release (R7)

## Current State (2026-11-26)

**Live status (open PRs, threat-model findings, what waits on Yannick): `docs/gpm/state/STATUS.md`.** Pickup prompt: `docs/gpm/state/NEXT-SESSION.md`.

### What's done
- 2026-11-26 — local release gates, no container (PR #6, merged `a3347cd`; `docs/saas/readiness/r1-findings.md` #38–#44): A-2-T3/T4 real-driver read-only acceptance (found and fixed: Oracle `conn.close(undefined)` NJS-005 broke every successful Oracle query on main since A-2; PG advisory locks now released before pool return; Oracle autonomous-tx/NEXTVAL/DBMS_LOCK pinned as grant-guarded limits). B-6 two SSO sessions converge ≤ 5.2 s. R2 upgrade 0.9.2 → main + restore drill (found and fixed: no shutdown handler, so a left-over WAL silently undid restores — bridge now closes the DB on SIGTERM/SIGINT/IPC `{type:'shutdown'}`, Electron stops it over IPC, runbook deletes `-wal`/`-shm`). A-4 fresh `npm ci --omit=dev` install walks the SSO journey (the image itself stays open). R4 agent key handling: per-agent `agent-data-key`, `encrypt-password`, owner-only files incl. Windows ACL (`bridge/utils/secretFile.cjs`). R5 evidence pack extended. `npm audit fix` (bridge runtime 0 advisories)
- 2026-10-22 — R4 agent hardening (ADR `docs/gpm/state/ADR-2026-10-22-agent-revoke-and-pinning.md`): revoke keeps the row, owner purge `DELETE /api/agents/:id/purge` (not over the operator channel), 30-day sweep; opt-in SPKI pinning in `bridge/agentTransport.cjs` (`pins` + `caFile` in agent-config.json, `agent.cjs pin`, `enroll --pin/--ca-file`). Pinning depends on `agent: false` (Node skips the identity check on resumed TLS sessions)
- 2026-10-21/22 — persistence correctness (`docs/gpm/plans/2026-10-21-persistence-correctness/evidence.md`): `POST /api/sync/import` owner-only, transactional, replayable (migration 013); goal forms wait for accepted saves; SQL NULL/blank scalars are `no_data` everywhere (`scalarResult`, also the dashboard KPI routes); 20 MB body limit only on import/migrate (`middleware/bodyParsers.cjs`); a retried create that meets its own `409 duplicate` is success
- 2026-09-07 — repository cleanup: stale docs and orphaned files removed (the March/May plan drafts, mockups, the bridge-only Dockerfile, the icon generator), line endings normalised (`.gitattributes`), dead code and copied helpers consolidated (see `chore(ui)`/`refactor(ui)` commits); the WHATS'ON Insights evaluation now lives in `../whatson-insights/`
- Full React app with Dashboard, Goals, Tasks, Team, Reports, Clients, Compare pages
- Bridge service with Oracle/PostgreSQL, connection CRUD, schema browser, auth/logging/rate-limit middleware, SQLite-backed CRUD routes + frontend bridgeSync
- Live Key Results: manual/live toggle per KR, SQL editor, batch sync, auto-sync on create/edit, bridge-side sync loop (15 min default, `bridge/liveSync.cjs`; `POST /api/kpi/sync-now` to trigger; progress recomputed client-side in `_mergeChanges`), staleness banner + per-KR stale labels (60 min threshold)
- Multi-client architecture: clients with connections, channels, SQL overrides
- Goal templates: materialization per client, full sync propagation
- KR history tracking: check-in with confidence + notes, monitoring mode per goal/client
- Three-view reporting: By Client, By Goal, By KR Template with sparklines, trends, drill-down
- Direction-aware KR progress (`krProgress()`) incl. lower-is-better and hold-the-line KRs
- Production readiness phases 1–7 complete (see docs/PRODUCTION-READINESS.md) — verdict: production-ready for internal/trusted-network use
- Code-split bundle (1.21MB → 67KB main), 0 npm vulns, Playwright E2E in CI
- localStorage quota-exceeded handler

- 2026-08-31 hardening pass (GPM, `docs/gpm/state/`): goal-template route contract fixed + contract-tested in CI, first-connect migration replaces the data-wipe path, bridge ships in packaged Electron builds (fork from inside app.asar, writable paths → userData), check-in propagation fixed (updated_at bump + ISO-vs-sqlite `since` normalization), bridge-write failures toast, audit 24→0, lint 0 + CI gate, shared live-KR batch builder (`src/utils/liveSync.ts`)

- 2026-09-04 — R6-6: the edition is visible — `src/editions/editionLabel.ts` feeds the sign-in card, the sidebar brand (cockpit in amber, client instances named after their pinned client) and `document.title`
- 2026-09-04 — R3 entitlements: tiers starter/pro/enterprise + caps in the provisioned env, server-side gates (FF-8), usage report and cockpit aggregate, UI degrades per tier. **0.9.2 released by CI alone** (`v0.9.2`: Windows/Linux installers, `ghcr.io/polycarpustack/broadcastokr-instance:0.9.2-{client,cockpit}`, `brokr-agent-0.9.2.tgz`). R7 release engineering: `release.yml` on `v*` tags, instance `Dockerfile`, agent bundle script, FF-5 capture script, desktop update signal (`src/utils/updates.ts`, daily GitHub check, toast + System Health line). R6-5 shipped (period archive) — R6 list complete: no operator action needs curl. R6-3 (TD-2) closed: the three modals remount by key, no `set-state-in-effect` suppressions left. R6-1 exit passed on the rig through the real cockpit UI (findings 35/36 fixed). R6-2 shipped: fleet board in Compare (cockpit), history-lite + template-id alignment + cockpit-side labels. R6 backlog: `docs/gpm/state/r6-backlog-2026-09-03.md`

- 2026-09-03 (late) — R6-1 shipped: operator channel cockpit → tenant (bridge + UI). On the cockpit a client's **Tenant** modal registers the instance, binds/adds/tests its WHATS'ON connection, pulls channels, mints the share token and agent enrolment tokens, lists/revokes agents; the client edition's Settings page gets the same agents panel. Finding 29 closed. R6 backlog: `docs/gpm/state/r6-backlog-2026-09-03.md`

- 2026-09-03 (evening) — D-3 shipped: connections and Dashboard KPI definitions moved from `config.json` into the tenant database (migration 007, additive), one-shot import with `.migrated` rename, refuse-while-referenced delete, backups are the `.db` alone. ADR `docs/gpm/state/ADR-2026-09-03-connection-store.md` also closes R6 item 4 (KPI vs live KR: keep both, share the store, name them apart)

- 2026-09-03 — R1 local validation rig is up (`docs/saas/readiness/r1-findings.md`): real Keycloak OIDC on both instances, real Oracle 19c (WHATS'ON PSI schema, thick driver) + Postgres 17 through the agent on read-only accounts, cockpit channel live. Fixes from the rig: cloud editions call the bridge same-origin (`BRIDGE_URL` defaults to `''` unless desktop), `POST /api/kpi/execute-batch` persists a KR's own result on the bridge (`storedKR` — a user's sync no longer vanishes at the next change poll), session-keyed rate limiter uses `ipKeyGenerator`. Instances start with `node --env-file=<inst>/.env bridge/server.cjs` — the bridge only auto-loads `bridge/.env`

### Next steps
1. Export history to file (if localStorage gets tight)
2. Phase 3 offline mutation queue (deferred — server convergence; note: first-connect migration now protects local data)
3. **Deferred to v1.1 — investigate AI assistance for KR querying** (decision 2026-09-03, `docs/gpm/state/DECISIONS-2026-09-03.md`): "model fills the builder" first, bridge-side, opt-in per instance, SELECT-only, preview-gated, scored against a golden set of real questions collected during R1 and the first demos. Design input: `docs/saas/2026-09-03-query-assist-spike.md`
4. (Longer-term, shared suite asset with WHATS'ON Insights) Adopt the ChartConfig/ChartRenderer contract from the Insights prototype (`../whatson-insights/whatson-insights.jsx` — chartType/title/insight/xKey/yKey/data/highlights; kept in the repo-root `whatson-insights/` folder as a design asset) if AI query → chart ever lands in BrOKR; rewrite to BrOKR conventions, don't merge the prototype
5. **Idea, parked — BrOKR as Mediagenix's own WHATS'ON usage monitor** (`docs/saas/2026-09-04-usage-telemetry-idea.md`): cockpit + fleet board already fit; needs stable template ids across tenants, tenant opt-in, entitlement carve-out, longer cockpit retention; spike = ten real questions checked against the PSI schema on the rig
6. **Intake for next backlog refinement — OKR ideas from the archived DashForge OKR layer** (`docs/gpm/state/okr-ideas-from-dashforge-2026-10-05.md`): goal alignment/parent goals (highest value), threshold alerts on live KRs, in-app notifications, comments with @mentions, periodic OKR reviews. Ideas only — rewrite to BrOKR conventions, don't port the code
