# Live pull-the-plug run — logical date 2026-12-22

The `2026-12-22` filename and `date` fields are the logical night label passed with `--date`; every actual timestamp inside is on **21 Dec 2026 UTC** (from `2026-12-21T06:01Z`), matching the wall-clock run.

This is a **separate 2-issue live plug test** executed on 21 December 2026 around 11:35–11:39 IST (UTC 06:01–06:09) against the fork `shreepalgoyal/tgen` with the hardened crew at `d5bcc64`. It is not part of the submitted 21 December unattended run.

Raw files here are unedited copies from the working state: `plan.json`, `results/`, `checkpoints/`, the fork's `MORNING_REPORT.md`, and `../2026-12-22.jsonl`.

## Commands

```bash
set -a; . ./.env; . ./.env.worker; set +a
export NIGHTSHIFT_ISSUES_PER_RUN=1 NIGHTSHIFT_MAX_ISSUES=2 NIGHTSHIFT_MAX_ATTEMPTS=2
export NIGHTSHIFT_EXCLUDE_ISSUE_KEYS="<the 12 keys from 21 Dec>"
node --import tsx src/cli.ts run --date 2026-12-22 --json > /tmp/plug-1.json

# tick 2, killed 2 s after the fix step started (checkpoint at superstep 2, next ["fix"])
node --import tsx src/cli.ts run --date 2026-12-22 --json > /tmp/plug-2.json 2>&1 &
PID=$!
# wait for second tirion.fix.start, then:
kill -9 $PID; pkill -9 -f "[t]irion --prompt" || true

# tick 3
node --import tsx src/cli.ts run --date 2026-12-22 --json > /tmp/plug-3.json
```

## Observed

- Tick 1 (324 s): issue `AaKUp_PWnoqXZKuEVsfq` (S3776) finished, PR #11 gate OK, marked ready.
- Tick 2: issue `AaKUp_PWnoqXZKuEVsfd` (S3358) started, characterization commit `0a9aed4` (`test/easing.test.js`), `tirion.fix.start` logged at superstep 2, then killed.
- Tick 3 (100 s): `night.start` `restarted:true`; `night.resume` `skippedFinished:1` (key `AaKUp_PWnoqXZKuEVsfq`), `pending:1`, `budget:1`; `issue.resume` `AaKUp_PWnoqXZKuEVsfd` `superstep:2`, `completed:["issue","branch","characterize"]`, `next:["fix"]`; the in-flight fix step reran (`tirion.fix.start` again for `sfd`, `tirion.fix.done ok=true 20.6s`), tests passed, PR gate OK, `sonar_after` clear, PR #12 marked ready.
- No second `issue.start` or `characterization.commit` for `sfd`; one result per issue.
- `MORNING_REPORT.md`: `Resumed after an interrupted run: 1 finished issue(s) were skipped, so no work was repeated.` and timeline `RESUME skipped 1 finished issue(s), continuing with 1 pending`, `RESUME AaKUp_PWnoqXZKuEVsfd from superstep 2`.
- Fork root's untracked `MORNING_REPORT.md` from the 21 Dec run was overwritten by this run's report; the unedited 21 Dec copy is preserved at `../2026-12-21/MORNING_REPORT.md` (SHA-256 `b72090527c191af30217992ed72919d8592b9b4da528247750e5ecf083da4217`).

## Hashes

```text
d59cdca245b1692c542a62b0daee94acd41d0bfe67727e1fbeee78e8c83af406  2026-12-22.jsonl
d39a1aa5c48221cd0806b776b5b46736e14c2d06c22d2d350ddfadf046fa36ad  2026-12-22/MORNING_REPORT.md
```

## Wording

Say **"finished steps don't repeat; the in-flight step reruns from its checkpoint and is idempotent"** — not "nothing repeats". The second `tirion.fix.start` for `sfd` is expected and shown above.
