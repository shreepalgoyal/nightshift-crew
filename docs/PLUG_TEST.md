# Pull-the-plug test (demo script)

Two ways to show that a `kill -9` mid-fix loses no finished work. Both are safe to run after the submitted overnight run and neither touches `runs/2026-12-21*` or `.omega/nights/2026-12-21/`. Finished steps do not repeat; the in-flight step reruns from its last checkpoint and is idempotent, so say "finished steps don't repeat", not "nothing repeats".

## Option A — offline, deterministic (~20 seconds, no keys)

Uses the mock workflow (`demo`) and a fresh state directory. This is the same engine as a live night: Omega workflow checkpoints, `issue.resume`, and `night.resume`.

```bash
cd <repo>
rm -rf .demo-plug .demo-plug-1.out .demo-plug-2.out

# 1. Start slowly so there is time to kill mid-issue.
NIGHTSHIFT_DEMO_STEP_MS=900 node --import tsx src/cli.ts demo --root .demo-plug --date 2026-12-22 > .demo-plug-1.out 2>&1 &
PID=$!

# 2. Wait until issue 1 is finished and issue 2 is in flight, then pull the plug.
while true; do
  if [ -f .demo-plug/.omega/nights/2026-12-22/results/mock-issue-1.json ] && \
     [ -f .demo-plug/.omega/nights/2026-12-22/checkpoints/mock-issue-2.json ]; then
    sleep 1
    kill -9 $PID
    break
  fi
  sleep 0.2
done
wait $PID 2>/dev/null || true
echo "killed pid $PID"
tail -n 2 .demo-plug/runs/2026-12-22.jsonl | cut -c1-180

# 3. Restart. It resumes issue 2 from its checkpoint and skips finished issue 1.
NIGHTSHIFT_DEMO_STEP_MS=100 node --import tsx src/cli.ts demo --root .demo-plug --date 2026-12-22 > .demo-plug-2.out 2>&1
grep -E "RESUME|tick skipped|idle heartbeat" .demo-plug-2.out
grep -E '"kind":"(night.resume|issue.resume)"' .demo-plug/runs/2026-12-22.jsonl | cut -c1-260
```

What to show on camera (about 10 seconds of screen):

1. `killed pid <PID>` plus the last log line ending at the checkpoint.
2. `RESUME mock-issue-2 from superstep <N>` from the second run.
3. `RESUME skipped 1 finished issue(s), continuing with 2 pending` in the report timeline.
4. The report still finishes with **2 fixed, 1 needs attention** and no issue has two results.

## Option B — live, 2 real issues, kill during Tirion's fix (~10 minutes, ~$0.02)

Uses `.env.worker` (fork `shreepalgoyal/tgen`) and date `2026-12-22` so the 21 Dec evidence is untouched. It excludes all 12 issue keys from the overnight run so the two new issues are fresh.

```bash
cd <repo>
set -a; . ./.env; . ./.env.worker; set +a
export NIGHTSHIFT_ISSUES_PER_RUN=1
export NIGHTSHIFT_MAX_ISSUES=2
export NIGHTSHIFT_MAX_ATTEMPTS=2
export NIGHTSHIFT_EXCLUDE_ISSUE_KEYS="AaKUp_PWnoqXZKuEVsfi,AaKUp_NenoqXZKuEVsfB,AaKUp_LTnoqXZKuEVsef,AaKUp_LEnoqXZKuEVsea,AaKUp_PWnoqXZKuEVsfh,AaKUp_PWnoqXZKuEVsfg,AaKUp_PWnoqXZKuEVsff,AaKUp_PWnoqXZKuEVsfe,AaKUp_MYnoqXZKuEVsey,AaKUp_LTnoqXZKuEVseg,AaKUp_L4noqXZKuEVseq,AaKUp_KCnoqXZKuEVseE,AaKUp_PWnoqXZKuEVsfX,AaKUp_PWnoqXZKuEVsfj,AaKUp_PWnoqXZKuEVsfk,AaKUp_PWnoqXZKuEVsfq"

# 1. First tick: plans 2 fresh issues and finishes issue 1.
node --import tsx src/cli.ts run --date 2026-12-22 --json > /tmp/plug-1.json

# 2. Second tick: starts issue 2. Kill it while Tirion is writing the fix.
node --import tsx src/cli.ts run --date 2026-12-22 --json > /tmp/plug-2.json 2>&1 &
PID=$!
until grep -q '"kind":"tirion.fix.start"' runs/2026-12-22.jsonl 2>/dev/null && \
      [ "$(grep -c '"kind":"tirion.fix.start"' runs/2026-12-22.jsonl)" -ge 2 ]; do
  sleep 2
done
kill -9 $PID
# Use the [t] bracket so pkill -f cannot match its own shell command line.
pkill -9 -f "[t]irion --prompt" || true     # stop the orphaned child, like a power cut
wait $PID 2>/dev/null || true
echo "killed mid-fix on issue 2"

# 3. Restart the same night: issue 1 is skipped, issue 2 resumes from its checkpoint.
node --import tsx src/cli.ts run --date 2026-12-22 --json > /tmp/plug-3.json
grep -E '"kind":"(night.resume|issue.resume)"' runs/2026-12-22.jsonl | cut -c1-260
grep -E "RESUME|issue 2|tick skipped" MORNING_REPORT.md | head
```

Expected lines in `runs/2026-12-22.jsonl`:

```text
{"kind":"night.resume","skippedFinished":1,"pending":1,"restarted":true,...}
{"kind":"issue.resume","issueKey":"<issue 2 key>","superstep":4,...}
```

and in `MORNING_REPORT.md`:

```text
- Resumed after an interrupted run: 1 finished issue(s) were skipped, so no work was repeated.
- ... RESUME skipped 1 finished issue(s), continuing with 1 pending
```

Before recording, confirm `/tmp/plug-1.json` shows exactly one finished issue. If the first tick produced no PR (Tirion failed), that is still a valid resume demo, but pick another date to keep the story clean. Do not delete `runs/2026-12-22*` afterwards — it is extra proof, not part of the submitted 21 Dec evidence.

## Result of our live run (21 Dec 2026, logical date 2026-12-22)

Run once on the hardened crew (`d5bcc64`), evidence copied to [`../runs/2026-12-22/`](../runs/2026-12-22/README.md):

- Tick 1 finished issue 1 (`AaKUp_PWnoqXZKuEVsfq`, S3776, PR #11) in 324 s. Note: our first command overrode `NIGHTSHIFT_EXCLUDE_ISSUE_KEYS` without the four older validation keys, so issue 1 was `sfq` (a real open issue on the fork); the updated list above includes all 16 keys.
- Tick 2 started issue 2 (`AaKUp_PWnoqXZKuEVsfd`, S3358), committed its characterization tests (`test/easing.test.js`) and logged `tirion.fix.start`; we killed it 2 s later, checkpoint at superstep 2 with `next: ["fix"]`.
- Tick 3 took 100 s. Log lines:
  - `{"kind":"night.start",...,"restarted":true}`
  - `{"kind":"night.resume","skippedFinished":1,"skippedFinishedKeys":["AaKUp_PWnoqXZKuEVsfq"],"pending":1,"budget":1,"restarted":true}`
  - `{"kind":"issue.resume","issueKey":"AaKUp_PWnoqXZKuEVsfd","superstep":2,"completed":["issue","branch","characterize"],"next":["fix"]}`
  - A second `tirion.fix.start` for `sfd` (the in-flight step reran), then `tirion.fix.done ok=true 20.6s`, `verify.done testsOk=true gateStatus=OK sonarAfter=clear`, `issue.final outcome=fixed` (PR #12, marked ready).
- No second `issue.start` or `characterization.commit` for `sfd`; one result per issue. Report: `Resumed after an interrupted run: 1 finished issue(s) were skipped, so no work was repeated.` and timeline `RESUME skipped 1 finished issue(s), continuing with 1 pending` / `RESUME AaKUp_PWnoqXZKuEVsfd from superstep 2`.
- Wording for the demo: **finished steps don't repeat; the in-flight step reruns from its checkpoint and is idempotent.**

## Result of the README offline run from a fresh clone

Re-run on 21 Dec 2026 from a fresh clone of `main` at `99ceb09` (after all four post-run hardening commits): `npm install` took 1.3 s, the kill landed after 5.3 s, the restart took 1.9 s, **~7.2 s total** for the kill/restart script. Output: `RESUME skipped 1 finished issue(s), continuing with 2 pending`, `issue.resume` for `mock-issue-2` at superstep 2 `completed:["issue","branch","characterize"]`, `next:["fix"]`, report **2 fixed, 1 needs attention**, 3 results and one result per issue.

The first fresh-clone run (at `d5bcc64` on 21 Dec) took **9 s total**: `npm install` 2 s, kill after 7 s, restart 2 s. Output: `RESUME skipped 1 finished issue(s), continuing with 2 pending`, `issue.resume` for `mock-issue-2` at superstep 2 `next:["fix"]`, report **2 fixed, 1 needs attention**.

The first attempt found a README bug: `npx tsx` left the child running when `kill -9 <pid>` hit the npx wrapper, so the restart hit the lock. The README now uses `node --import tsx` so `$!` is the CLI process and has the copy-paste script; the script itself was not changed.
