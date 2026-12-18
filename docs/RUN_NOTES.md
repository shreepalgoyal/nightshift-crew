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

### Running totals
- OpenRouter spend: check `curl -s https://openrouter.ai/api/v1/key -H "Authorization: Bearer $OPENROUTER_API_KEY"` (limit / usage / remaining — never print the key).
- Tirion commits on `main`: 3 of 5 (plus 4 scaffold/early commits by OpenCode).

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
