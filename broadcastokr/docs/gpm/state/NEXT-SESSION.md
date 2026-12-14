# Pickup Prompt — Next Session

Older pickup blocks (2026-09-04 → 2026-12-11) are in git history: `git log -p -- docs/gpm/state/NEXT-SESSION.md`.

## 2026-12-14 — PRs #7–#17 merged; paste this block

We're continuing BroadcastOKR (app in `broadcastokr/`, repo root one level up). **Talk to Yannick in plain
Dutch**: short and concrete. Read `docs/gpm/state/STATUS.md` first. It holds:
- what was merged on 2026-12-14 and how the conflicts were resolved;
- where every threat-model finding stands;
- what waits on Yannick;
- this PC's facts.

`CLAUDE.md` is current for main.

**Rules that hold every session:**
- **Never merge a PR yourself** unless Yannick asks for it in the session. Open it, watch CI, report.
- **Commits:** stage explicit paths, never `git add -A`. The secret-guard hook checks staged content, so stage in a
  separate command before committing. Test fixtures with a fake secret need `// pragma: allowlist secret` on the line.
- **Never commit** `../whats-on-semantic-query-workbench/` or its zip.
- **Demo databases** (`wonpoc*` on PG17 `:5433`): read-only, never write. Use a disposable `brokr_*` database for
  acceptance runs, and drop it afterwards.
- **Branches:** `git branch -D` is blocked by a hook; use `-d`.
- **TLS:** never disable TLS checks; use `NODE_OPTIONS=--use-system-ca`.
- **Editing CRLF files with a script:** normalise `\r\n`, and use slice-based replacement. `String.replace` with a
  replacement containing `$` patterns corrupts code.
- **Local `node_modules`:** installed for the Excel libraries of #11, which is now on main. After a pull, run `npm ci` if
  `tsc` or a test complains about a missing package.

**Start here:**
1. Run `git fetch` and `gh pr list`. PRs #7–#17 are on main (2026-12-14).
2. Update CLAUDE.md: test counts (bridge 359 pass + 2 skipped on Windows), and the stack line for
   Electron 45 / better-sqlite3 13 / the Excel libraries.
3. Rebase Dependabot #1 (TypeScript 6), merge on green CI if Yannick agrees. Check that Dependabot closed #2, #3
   and #5 itself.
4. Offer release **0.9.3**: CHANGELOG entry, version bump in both `package.json` files, tag `v0.9.3`;
   `release.yml` does the rest.

**Next work if Yannick decides:**
- **T4 (who may sign in).** Recommended: a domain allowlist in the instance env (e.g. `BRIDGE_OIDC_ALLOWED_DOMAINS`),
  checked in `routes/auth.cjs` before `upsertSsoUser`. The alternatives are an IdP group claim or invite-only.
- **T6 remainder.** Record which agent first fed a KR and refuse others. This needs a migration, plus a UI to
  rebind a KR to another agent.

**Next work without a decision** (offer it, from the K01 review in STATUS.md):
- **Tests:**
  - a cloud-edition E2E in CI (client mode, fake IdP);
  - change-poll loop tests;
  - a body-shape route contract.
- **Cleanup:** CLAUDE.md, to about half its length; its "Current State" should point to STATUS.md.
- **Architecture:**
  - the history cap in one place;
  - the importer stops requiring routes.
