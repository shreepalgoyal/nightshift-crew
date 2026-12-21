# Run notes — raw material for the feedback form and the honest report

One entry per attempt: what we tried, what broke, what worked, what it cost. No edits after the fact
(append corrections instead). Never paste tokens or keys here.

## Template

### YYYY-MM-DD HH:MM IST — <short title>
- **Tried:**
- **Broke / slowed us down:**
- **Worked:**
- **Cost:**
- **Decision / next step:**

## Entries

### 2026-12-18 — Model + keys + first repo
- **Tried:** OpenRouter key ($2 cap) with `deepseek/deepseek-v4.1-flash-1214` for both Omega and Tirion headless; provider order `modelrun, anyscale, sail-research, stepfun, hyperbolic`.
- **Broke / slowed us down:** Populating `.env` exposed a real bug: `NIGHTSHIFT_MOCK=true` still read `OMEGA_MODEL` from `.env`, so the "offline" demo called the real Reviewer model and the plug test failed. SonarQube's plan naming changed (Free vs OSS) and CI-based analysis requires Automatic Analysis to be off.
- **Worked:** Headless `tirion --mode build` took the bug report, wrote the regression test, fixed `loadConfig`, ran the suite and finished in 21 s for ~$0.001. Provider routing recorded `served_provider: modelrun`.
- **Cost:** ≈ $0.0015 by end of day.
- **Decision / next step:** start from a clean public repo, leave Sonar way untouched, use the OSS plan.

### 2026-12-19 — Making the night visible and trustworthy
- **Tried:** Pacing for a 6-hour shift + resume visibility; a coverage guard against tautological tests; tests for the guard's live branches.
- **Broke / slowed us down:** Nothing broke; noticed that untested live branches in the new guard could drop new-code coverage below Sonar way's 80% threshold, so added 5 tests for them before pushing.
- **Worked:** 3 Tirion tasks (14, 18, 21 tool calls) in ~65–97 s each; 107 → 112 tests, ~93% statements.
- **Cost:** ≈ $0.013 across the three tasks.
- **Decision / next step:** Sonar project + token (user), then first real issue end to end.

### 2026-12-20 23:00–2026-12-21 00:17 IST — Pre-run hardening and live two-commit validation
- **Tried:** Before the 6-hour run: path denylist for `.github/**`, lockfiles, `package.json` and `sonar-project.properties`; Scout ranking with a per-rule cap (`floor(maxIssues/3)`) and preferred `S3776`/`S3358` picks, renames `S7726` last; worker pacing in `.env.worker` (12 issues / 12 PRs / one per 30 min, fork target `shreepalgoyal/tgen`); README disclosure of the org-level JavaScript default profile switch (`Sonar way core` → `Sonar way comprehensive`) and removal of the unverified "formerly named Sonar way" claim; live one-issue validation; then the two-commit characterization flow (`test: characterize … before the fix` commit, then `fix(sonar): …`).
- **Broke / slowed us down:**
  - `git add` with exclusion pathspecs failed on gitignored directories (`coverage`, `node_modules`), and `returnToBase` (`checkout -f`) silently discarded Tirion's valid refactor for issue `AaKUp_PWnoqXZKuEVsfq` (`no-change`). Fixed in `f9cd8f6` by staging only filtered pending paths; the failed diff is gone (honestly recorded as `no-change`).
  - Issue `AaKUp_PWnoqXZKuEVsfk` (S3776) was fixed and pushed, then the coverage guard refused it: the refactor's new helper lines were uncovered (`uncharacterized`, no PR). Branch `nightshift/aakup-pwnoqxzkuevsfk` remains on the fork, unmerged. That failure is what motivated building characterization tests before refactors.
  - `listIssues` sent `s: "severity"`; the API expects `s: "SEVERITY"` (400 otherwise). Fixed in `e410749`.
  - `doctor` prints `FAIL env file no .env (shell environment only)` when env comes from the shell via `set -a; . ./.env`; harmless but noisy.
- **Worked:**
  - Live one-commit fix `AaKUp_PWnoqXZKuEVsfX` (S7740, `this` → `self`): draft PR #1 on the fork → PR gate OK → `sonar_after` clear → ready; PR CI green; nothing merged.
  - Live two-commit fix `AaKUp_PWnoqXZKuEVsfj` (S3776, cognitive complexity 19 → 15): commit `2c89205` added 7 characterization tests in `test/test.js` that passed on the unchanged code; commit `d252b97` extracted `applyItemDefaults`. Draft PR #2 → PR gate OK (new-code coverage 100.0%) → `sonar_after` clear (S3776 count 0 on the PR) → marked ready; PR CI green; nothing merged.
  - Mutation check on the fixed branch: skipping the `shape` default in `applyItemDefaults` made the characterization test `fills missing effect defaults while keeping supplied values` fail; the coverage guard reported all changed executable lines covered. The tests catch behavior changes in the changed function.
  - Crew suite 137 → 156 tests across 16 files; ~91.8% statements / ~93.4% lines; crew CI green; crew Sonar gate OK, 0 open issues.
- **Cost:** Not measured separately for the two live validation runs; the whole hackathon OpenRouter spend is still about $0.03 (check with the OpenRouter key endpoint in "Running totals").
- **Decision / next step:** Steps 1–6 are done and validated on the fork. Do not add features before the run. The 6-hour run will execute on this Mac on a charger with sleep disabled (`caffeinate -dimsu`), after a fresh date/plan and clean fork; start by Mon 21 Dec 20:00 IST. Keep PR #1 and PR #2 open and unmerged.

### Running totals
- OpenRouter spend: check `curl -s https://openrouter.ai/api/v1/key -H "Authorization: Bearer $OPENROUTER_API_KEY"` (limit / usage / remaining — never print the key).
- Commit authorship on `main`: see the "AI tools used" section of [`README.md`](../README.md) for the exact snapshot (8 full Tirion commits, 1 mixed commit split by file, and the remaining OpenCode commits).

### 2026-12-20 — Sonar regions, the real gate endpoint, and PR-first gating
- **Tried:** Point the crew at the US SonarQube Cloud region (`sonarqube.us`) via `SONAR_REGION` / `SONAR_HOST_URL`, and support both gate modes (`pullRequest` default, `branch` optional).
- **Found against the live host:** the old gate URL `/api/quality-gates/project_status` returns 404 on both sonarcloud.io and sonarqube.us; the real path is `/api/qualitygates/project_status` (no hyphen). Probed live: `branch=main` returned `status: NONE` (project exists, not yet scanned), and both `pullRequest=<n>` on the gate endpoint and `/api/issues/search?...&pullRequest=<n>` are accepted.
- **Worked:** Tirion added draft-PR support and `markPullRequestReady` in `src/tools/gitops.ts` with tests (13 tool calls, ~$0.004). OpenCode/DeepSeek wired config, API, workflow, CI and docs. 130 → 135 tests, ~92.5% statements.
- **Decision / next step:** first real scan + token, then verify a live `pullRequest` gate result before starting the 6-hour run.

### 2026-12-19 03:30 — Tightening the guard exposed two second-order bugs
- **Tried:** Change the coverage guard to allow deletion-only changes (removing an unused import adds no new line to cover), and add a test for it.
- **Broke / slowed us down:** The full suite went red on 8 tests after `.env` switched to 6-hour pacing values: `process.loadEnvFile()` picked up `NIGHTSHIFT_ISSUES_PER_RUN=1` and a 20-minute interval, so tests expecting three issues or a 15-minute schedule failed. Tirion stopped with `recovery_exhausted` because its verification command kept failing for an unrelated reason. Fixed by pinning test defaults in `vitest.config.ts` (`test.env`) rather than editing any test expectations.
- **Worked:** Tirion had already completed the guard + test edits; the env leak fix was one config block. 113 tests pass.
- **Cost:** ≈ $0.004 for the incomplete run.
- **Decision / next step:** developer `.env` values must never affect the suite again; verify locally with the live `.env` in place before every push.

### 2026-12-19 03:45 — Pacing leaked into the demo
- **Broke:** After setting 6-hour pacing in `.env`, `npm run demo` silently processed only 1 of 3 mock issues (and a second run on the same `.demo/` correctly showed the new resume row: 3 finished issues skipped). Same class of bug as the earlier mock-mode leak: live `.env` values reaching a mode that should be self-contained.
- **Worked:** Tirion pinned `issuesPerRun: 0` / `issueSpacingMs: 0` in `cmdDemo` and added a regression test; fresh demo shows 3 picked, 2 PRs, 1 needs attention.
