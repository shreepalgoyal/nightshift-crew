# Overnight run — 21 December 2026

Unattended shift: **00:32:35 → 07:02:35 IST** (`2026-12-20T19:02:35.594Z` → `2026-12-21T01:32:35.598Z`), 6.500 h, process exited on its own (`shift.stop`, `reason: "duration"`).

Target repository: fork `shreepalgoyal/tgen` (base `master` `679cb9f`). The crew repository itself was not modified during the shift.

## What is in this folder

| File | Origin | Edited? |
| --- | --- | --- |
| `../2026-12-21.jsonl` | Raw run log, 858 events, one JSON object per line | No |
| `plan.json` | `.omega/nights/2026-12-21/plan.json` from the worker clone | No |
| `results/*.json` | Per-issue results from `.omega/nights/2026-12-21/results/` | No |
| `checkpoints/*.json` | Omega workflow checkpoints from `.omega/nights/2026-12-21/checkpoints/` | No |
| `nightly.schedule.json` | Schedule state at the end of the shift | No |
| `shift.out` | stdout/stderr of the `shift` process | No |
| `MORNING_REPORT.md` | Report generated during the run | No |
| `MORNING_REPORT.regenerated.md` | Same plan/results/log rendered by the report code after the fixes below | Derived |

SHA-256:

```text
5486f521ac8a0087f6af31e0e9f99de1cc85783aeebe70ad6ba15120f912ad77  2026-12-21.jsonl
b72090527c191af30217992ed72919d8592b9b4da528247750e5ecf083da4217  MORNING_REPORT.md
692fe7b122007740ad3aa54318994286b29a9be7d4565cb9c73c1a52507133c3  MORNING_REPORT.regenerated.md
```

## Headline result

12 issues attempted · 8 pull requests opened (#3–#10 on `shreepalgoyal/tgen`) · 6 marked ready (#3, #4, #6, #7, #8, #9) · 2 left as drafts after Reviewer refusals (#5, #10) · 4 runs without a PR (`sea`, `seq`, `seg`, `seE`) · all 8 PR gates `OK`, all 8 `sonar_after` clear, nothing merged.

## What the original report got wrong (and the fixes)

The original `MORNING_REPORT.md` is kept unedited as evidence. Three defects in the crew's output showed up only on a real run:

1. **Normal tick skips were called a resume.** Every tick after the first printed "Resumed from a previous run: N finished issue(s)". Nothing crashed that night. The report now checks whether a `night.start` was left without a `night.finished` and only uses "resumed" wording when that is true; otherwise it says finished issues were skipped earlier in the same shift.
2. **`Tirion exited 1 ([object Object])`.** Tirion returned `outcome` as an object (`{"status":"failed"}`) on the live build. Outcomes are now flattened to a string before storage and legacy results render readably.
3. **The timeline only showed the last 14 lines** of a 6.5-hour log. It now lists every work tick (issue, characterization commit, Tirion duration, gate result, published outcome) and collapses the 332 idle heartbeats into one count.

## Reviewer input audit (all 12 calls)

The review tool used to slice the combined diff at 12,000 characters, with characterization tests first. That is what happened to PR #5 (`AaKUp_LTnoqXZKuEVsef`):

- Characterization test commit: 16,072 bytes. Pending fix commit: 15,650 bytes.
- The ceiling cut the input at 12,000 characters inside `test/fractal.js`, so the Reviewer literally saw only tests and replied `REJECT: diff shows only characterization tests`.
- That was a crew bug, not a bad fix. The fix commit `08cbf9b` is on the branch and the PR contains both commits.

| Reviewer call | Input chars | Production hunk seen | Truncated |
| --- | ---: | --- | --- |
| `sfi` (PR #3) | 10,917 | yes | no |
| `sfB` (PR #4) | 10,869 | yes | no |
| `sef` (PR #5) | 12,000 | **no** | **yes** |
| `sea` (no PR) | 6,605 | yes | no |
| `sfh` (PR #6) | 3,670 | yes | no |
| `sfg` (PR #7) | 2,330 | yes | no |
| `sff` (PR #8) | 1,750 | yes | no |
| `sfe` (PR #9) | 1,679 | yes | no |
| `sey` (PR #10) | 538 | yes | no |
| `seg` (no PR) | 12,000 | yes (partial) | **yes** |
| `seq` (no PR) | 2,379 | yes | no |
| `seE` (no PR) | 1,029 | yes | no |

Every approval was based on a diff that included the production change. Only PR #5 was rejected on an input that omitted the fix. The review input is now built by `composeReviewDiff`: 32,000-character budget, fix diff first, tests second, changed files listed at the top. Re-rendered against PR #5's real commits, the input is 31,489 characters and includes both diffs completely.

## The other three failures

- **`sea` and `seq` were the same Prettier detour.** Neither repository has Prettier installed as a dependency. Tirion ran `npx prettier` and pulled an unpinned version; on `sea` it failed the run outright, and on `seq` it spent ~15 minutes checking formatting and then had a destructive cleanup command denied, which cancelled the turn — after it had already written the fix. The crew now tells Tirion not to run formatters, linters or `npx`, runs it with `npm_config_offline=true`, and still verifies a committed diff when Tirion exits non-zero (tests, coverage guard, gate and Reviewer remain the deciders).
- **`seg` and `seE`** changed lines the coverage guard could not find exercised by tests (`uncharacterized`). That is the guard working as designed.
- **No backfill.** `refreshPlan` returned early once the plan had 12 entries, so failed slots were never refilled on later ticks. The plan now replaces failed/refused slots from the scout list up to `NIGHTSHIFT_MAX_ATTEMPTS` (default `2 × maxIssues`).

## Spend

OpenRouter total after the night: **$0.089320**; before the shift: $0.033279 → overnight **~$0.056**. No exit-75 retries, no network errors.

## Disclosures

- The Mac ran on battery for part of the night.
- GitHub and OpenRouter dashboards were checked read-only during the run.
- Neither touched the agents or their state. The raw log and checkpoints are unedited.
