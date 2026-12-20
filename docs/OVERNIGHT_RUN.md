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

## Results (filled in after the shift stops)

_Pending completion of the unattended shift._
