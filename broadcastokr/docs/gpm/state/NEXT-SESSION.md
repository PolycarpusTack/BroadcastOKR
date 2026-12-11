# Pickup Prompt — Next Session

Older pickup blocks (2026-09-04 → 2026-12-11) are in git history: `git log -p -- docs/gpm/state/NEXT-SESSION.md`.

## 2026-12-11 (end of day) — eleven PRs waiting; paste this block

We're continuing BroadcastOKR (app in `broadcastokr/`, repo root one level up). **Talk to Yannick in plain
Dutch**: short and concrete. Read `docs/gpm/state/STATUS.md` first. It holds:
- the open PRs, their merge order and the conflicts to expect;
- where every threat-model finding stands;
- what waits on Yannick;
- this PC's facts.

`CLAUDE.md` is current for main.

**Rules that hold every session:**
- **Never merge a PR yourself.** Open it, watch CI, report.
- **Commits:** stage explicit paths, never `git add -A`. The secret-guard hook checks staged content, so stage in a
  separate command before committing. Test fixtures with a fake secret need `// pragma: allowlist secret` on the line.
- **Never commit** `../whats-on-semantic-query-workbench/` or its zip.
- **Demo databases** (`wonpoc*` on PG17 `:5433`): read-only, never write. Use a disposable `brokr_*` database for
  acceptance runs, and drop it afterwards.
- **Branches:** `git branch -D` is blocked by a hook; use `-d`.
- **TLS:** never disable TLS checks; use `NODE_OPTIONS=--use-system-ca`.
- **Editing CRLF files with a script:** normalise `\r\n`, and use slice-based replacement. `String.replace` with a
  replacement containing `$` patterns corrupts code.
- **Local `node_modules`:** currently match `deps/replace-exceljs` (#11). On a branch from main, `tsc` complains
  about `exceljs`. Leave type-check and build to CI there, or `npm ci` first.

**Start here:**
1. Run `gh pr list` and `git fetch`. See what Yannick merged since 2026-12-11.
2. For each merge, rebase the remaining PRs and resolve the expected conflicts (STATUS.md lists them; keep both
   sides). Rerun the bridge suite, wait for CI, then tell Yannick which PR is next.
3. Once #7, #8 and #11 are merged:
   - update CLAUDE.md: test counts, and the stack line for Electron 45 / better-sqlite3 13 / Excel libraries;
   - rebase Dependabot #1 (TypeScript 6);
   - check that Dependabot closed #2, #3 and #5 itself.
4. Everything merged → offer release **0.9.3**: CHANGELOG entry, version bump in both `package.json` files,
   tag `v0.9.3`; `release.yml` does the rest.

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
