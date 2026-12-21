# Overnight unattended shift — 2026-12-21

This is the real ≥6.5-hour unattended run for the Night Shift hackathon. The log is raw crew
output in `runs/2026-12-21.jsonl`; it is never edited.

## Exact timing

- **Started:** Monday 21 December 2026, **00:32:35.594 IST** (`2026-12-20T19:02:35.594Z`)
- **Scheduled stop:** Monday 21 December 2026, **07:02:35.593 IST** (`2026-12-21T01:32:35.593Z`)
- **Duration:** 6.5 hours (`--hours 6.5`)
- **Logical night date / state:** `2026-12-21` (`--date 2026-12-21`), `.omega/nights/2026-12-21/`
- **Raw log:** `runs/2026-12-21.jsonl`; stdout/stderr: `runs/shift.out`
- **Target worker clone:** `shreepalgoyal/tgen`, branch `master`, commit `679cb9f`

## Command

```bash
set -a; . ./.env; . ./.env.worker; set +a
caffeinate -dimsu nohup npx tsx src/cli.ts shift --date 2026-12-21 --hours 6.5 --json > runs/shift.out 2>&1 &
```

## Pre-flight checklist

- AC power connected, charger detected, lid open, sleep prevented by `caffeinate -dimsu`
- GitHub, SonarQube Cloud US host and OpenRouter reachable
- OpenRouter key limit $5, usage at start $0.033, remaining $4.966
- `.env.worker` target overrides verified: fork repo, `master`, Sonar project `shreepalgoyal_tgen`, pull-request gate mode, 12 issues/PRs, 1 issue per 30-minute tick
- Fork working tree clean on `master` at `679cb9f`; stale validation report removed
- Fresh plan selected 12 fresh issues (4×S3776, 4×S3358, 2×S107, 2×S7721); the four validation keys (`AaKUp_PWnoqXZKuEVsfX`, `AaKUp_PWnoqXZKuEVsfj`, `AaKUp_PWnoqXZKuEVsfk`, `AaKUp_PWnoqXZKuEVsfq`) were excluded
- Crew commit at launch: `03a474a` (CI and SonarQube gate green; 161 tests)

## Log contract

- Every event written inside a tick carries the ISO `tickAt` time of the tick that triggered it.
- `tirion.*.start` and `tirion.*.done` events record Tirion's configured provider/model and the
  unique requested/served provider-model routes from Tirion's own `usage.provider_requests` evidence.
- `reviewer.call` records the Reviewer's configured provider/model plus the upstream
  `servedProvider`/`servedModel` OpenRouter reported in Omega's response metadata.
- `shift.start`, `tick.idle`/`tick.due`, and `shift.stop` give the start, stop, and heartbeat times.

## Results

- **Stopped:** Monday 21 December 2026, **07:02:35.598 IST** (`2026-12-21T01:32:35.598Z`), span **6.500 h**, `shift.stop` `reason: "duration"`, `signal: null`, `errors: 0`; the process exited on its own.
- **Log:** `runs/2026-12-21.jsonl`, 858 events, 219,235 bytes. 344 ticks = **12 work ticks + 332 idle heartbeats**; `tick.due` 12, `tick.done` 12, `tick.error` 0. Largest gap 913.1 s inside the `seq` Tirion fix (Prettier/npx detour, not sleep or network).
- **Outcome:** 12 issues attempted, 8 pull requests opened (#3–#10), 6 marked ready (#3, #4, #6, #7, #8, #9), 2 drafts after Reviewer refusals (#5, #10), 4 runs without a PR (`sea`, `seq` = `tirion-failed`; `seg`, `seE` = `uncharacterized`). All 8 PR gates `OK`, all 8 `sonar_after` clear, 0 merged.
- **PR #10 (`sey`, S107):** gate OK and rule gone, Reviewer rejected: `arguments[7]` hid the 8th parameter instead of refactoring to an options object. Kept as an honest refusal.
- **PR #5 (`sef`, S3776):** Reviewer rejected because the 12,000-char review input was filled by the 15.8 KB test diff before the 15.5 KB fix; the branch has both commits. Fixed in `composeReviewDiff` (fix first, 32k budget, file list, `reviewer.diff` log); re-rendered input is 31,489 chars with both diffs.
- **`sea` / `seq`:** both ran `npx prettier` from the network; `seq` spent ~15 min formatting and was cancelled when a destructive cleanup was refused after the fix was written. Fixed with prompt rules, `npm_config_offline=true`, and verifying a committed diff even when Tirion exits non-zero.
- **Fixed after the run:** within-shift skip vs crash-resume wording, `[object Object]` Tirion outcome, compact work-tick timeline, slot backfill up to `NIGHTSHIFT_MAX_ATTEMPTS`.
- **Spend:** OpenRouter total $0.089320 ($0.033279 before → ~$0.056 overnight), remaining $4.91068. No exit-75 retries, no network errors.
- **Evidence bundle:** `runs/2026-12-21/` (unedited log, plan, results, checkpoints, schedule, shift output, original report, regenerated report) with hashes, 12-call review-input audit and defect notes in `runs/2026-12-21/README.md`.
- **Disclosures:** the Mac ran on battery for part of the night; GitHub and OpenRouter dashboards were checked read-only during the run. Neither touched the agents. The shift was not killed or restarted; the pull-the-plug test is a separate short run (`docs/PLUG_TEST.md`).
