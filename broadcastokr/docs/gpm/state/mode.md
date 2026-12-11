# Execution Mode

**DELIVERY** — set 2026-08-31 after completing hardening EPICs A+B. The sync-path defects that forced HARDENING are fixed and contract-guarded in CI; open debt is TD-1/TD-2 in the backlog file. Feature work may resume; the sync-path contract test gates regressions.

Active roadmap: `docs/saas/2026-08-31-tiered-development-plan.md` — **ALL THREE TIERS COMPLETE** (2026-08-31): Desktop core, Client Edition, Internal Cockpit. Active roadmap: `docs/saas/2026-08-31-readiness-plan.md` — the final third, closed scope to 95% (R1 validation rig → R2 fleet ops / R4 hardening in parallel → R3 entitlements, R5 compliance, R6 product completeness, R7 release engineering). R1 first; each EPIC decomposed at kickoff.

History: HARDENING 2026-08-31 (current-state evaluation → hardening backlog, same date). The per-tier phase summaries of 2026-08-31 were removed on 2026-12-11; they are in git history.

Current state and open work: `STATUS.md`.

Side track (PARKED 2026-10-01): **cockpit usage metrics**. The spike is done on lab data (`docs/saas/usage-spike/`). It waits for remote access to client environments to run `remote_check_oracle.sql`. Pickup block: `NEXT-SESSION.md` 2026-10-01. It does not change the readiness roadmap above.
