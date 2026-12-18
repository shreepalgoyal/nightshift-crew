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
