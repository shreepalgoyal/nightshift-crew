# Night Shift Crew — an overnight SonarQube tech-debt crew

**Tirion fixes. Omega keeps going. SonarQube decides.**

Night Shift Crew is an autonomous overnight crew that reads open issues from **SonarQube Cloud**, gives the safe ones to **Tirion** to fix, and verifies every fix with the test suite and the **SonarQube quality gate**. One LLM agent (the **Reviewer**) checks each diff; the rest of the pipeline is deterministic TypeScript stages. In the default PR-first mode the crew opens a **draft** pull request so SonarQube can analyse it, and marks it ready only after the Reviewer approves, tests pass, the PR's quality gate is green and the fixed rule is no longer reported. The crew never merges. In the morning you get a `MORNING_REPORT.md` — what shipped, what failed, and what needs a human.

**Quick links:** [Morning dashboard](https://shreepalgoyal.github.io/nightshift-crew/) · [Raw overnight run log](./runs/2026-12-21.jsonl) · [Morning report](./runs/2026-12-21/MORNING_REPORT.md) · [SonarQube Cloud project](https://sonarqube.us/project/overview?id=shreepalgoyal_nightshift-crew) · [Target fork](https://github.com/shreepalgoyal/tgen)

Built for the **[Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift)** (WeMakeDevs × Sonar × Future AGI) on the *Tech Debt Night Crew* idea.

- **Tirion** (Sonar's coding agent) writes every code fix in headless mode.
- **Omega** (Future AGI's agent runtime) orchestrates each issue as a crash-safe workflow on a durable `AgentWorkflowRunner`. The only Omega LLM agent in that workflow is the Reviewer, which has to approve Tirion's diff before anything is committed.
- **SonarQube** is both the source of work and the judge of every fix.

---

## The overnight run — 21 December 2026

**00:32:35 → 07:02:35 IST, 6.500 hours unattended, process exited on its own** (`shift.stop`, `reason: "duration"`, 0 errors). The raw log has 858 events in [`runs/2026-12-21.jsonl`](./runs/2026-12-21.jsonl): 12 work ticks and 332 idle heartbeats. The unedited evidence bundle — raw log, plan, results, checkpoints, schedule and the report generated that night — is in [`runs/2026-12-21/`](./runs/2026-12-21/README.md).

The same evidence is rendered as a scannable static **morning dashboard** at **[shreepalgoyal.github.io/nightshift-crew](https://shreepalgoyal.github.io/nightshift-crew/)** (built by `npm run dashboard` from [`src/dashboard.ts`](./src/dashboard.ts); generated file at [`docs/index.html`](./docs/index.html)). It opens on the 6.5 h overnight shift and keeps the separate `2026-12-22` plug test on its own tab; it shows the PR cards, the honest Reviewer refusal on #10, the truncated review input on #5, the needs-a-human list, resume evidence and cost.

| Result on the fork `shreepalgoyal/tgen` | Count |
| --- | ---: |
| Issues attempted | 12 |
| Pull requests opened ([#3](https://github.com/shreepalgoyal/tgen/pull/3)–[#10](https://github.com/shreepalgoyal/tgen/pull/10)) | 8 |
| Marked ready after Reviewer approve + tests + coverage guard + PR gate `OK` + `sonar_after` clear | 6 (#3, #4, #6, #7, #8, #9) |
| Draft PRs left open after Reviewer refusals | 2 (#5, #10) |
| Runs without a PR (`tirion-failed` ×2, `uncharacterized` ×2) | 4 |
| Merged | 0 |

Reviewer verdicts across all 12 runs were **10 APPROVE, 2 REJECT**:

| Verdict | Runs | What happened next |
| --- | --- | --- |
| APPROVE → ready PR | 6 (`sfi`, `sfB`, `sfh`, `sfg`, `sff`, `sfe`) | Tests passed, coverage guard passed, PR gate `OK`, `sonar_after` clear, marked ready (#3, #4, #6, #7, #8, #9). |
| APPROVE → no PR | 2 (`sea`, `seq`) | Tirion exited 1 after committing and pushing the fix. Under the launch commit, verification was skipped whenever Tirion exited non-zero, so tests were not run, the gate was `NOT_RUN`, and the outcome was `tirion-failed`. |
| APPROVE → no PR | 2 (`seg`, `seE`) | Tests passed, but the coverage guard returned `uncharacterized`; no PR was opened. |
| REJECT | 2 (`sef`, `sey`) | Draft PRs #5 and #10 stayed open: `sef` was rejected from a truncated input that showed only tests, `sey` was rejected on the code itself. |

**Report wording and draft PR links in the saved reports.** `runs/2026-12-21/MORNING_REPORT.md` and `MORNING_REPORT.regenerated.md` say **"tests failed"** for `sea` and `seq`. The raw log shows `verify.skipped` (`reason: "no fix commit"`) and `testsOk: false` is the skipped-verification default: tests were never run. The renderer now records `testsRan` and says **"tests not run"** for skipped verification, **"tests passed"** only when tests ran and passed, and **"tests failed"** only when tests actually ran and failed; historical results without `testsRan` use the skipped-verification signature. The same reports show only the branch for draft PRs #5 and #10 because the saved results have `prUrl: null`; publish now keeps draft PR URLs and the report recovers historical draft links from `pr.draft` log events, so a future regeneration can show `Draft pull request (not ready): <url>` for both. The saved raw log and both report files under `runs/` are left unedited.

**The best demo is PR #10.** SonarQube's gate passed and the `S107` rule was gone, but the Reviewer refused the fix: *"arguments[7] hack games the rule; refactor to an options object instead of hiding the 8th parameter."* The scanner was satisfied; the reviewer was not. That is the proof the crew is not a gate-chaser.

**PR #5 is an honest bug story, not a hidden failure.** The Reviewer said it saw only characterization tests. It was right about its input: the review tool cut the combined diff at 12,000 characters with tests first, and the 15.8 KB test diff filled the budget, so the 15.5 KB fix never reached the model. The fix branch has both commits and passes tests and gate. The review input now puts the fix first under a 32,000-character budget and lists changed files at the top (`composeReviewDiff`); re-rendered against the real commits, PR #5's input is 31,489 characters and contains both diffs.

**The six ready-PR approvals were based on the fix, not on a truncated input.** For each ready PR the Reviewer's input was untruncated and contained the production hunks in `src/tgen-generator.js` (total input chars / fix-diff chars): #3 `sfi` 10,917 / 1,482 · #4 `sfB` 10,869 / 4,755 · #6 `sfh` 3,670 / 1,009 · #7 `sfg` 2,330 / 972 · #8 `sff` 1,750 / 617 · #9 `sfe` 1,679 / 622. The other six calls in the 12-call audit: PR #5 `sef` (12,000, tests only, rejected), PR #10 `sey` (538, fix seen, rejected on the code), `sea` (6,605, fix seen), `seg` (12,000, production-only diff truncated, no PR because the coverage guard blocked it), `seq` (2,379, fix seen), `seE` (1,029, fix seen). Full audit: [`runs/2026-12-21/README.md`](./runs/2026-12-21/README.md).

**Two of the four no-PR runs were the same self-inflicted detour.** `sea` and `seq` both found no local Prettier and ran `npx prettier`, which downloaded an unpinned version from the network; `seq` spent 15 minutes on formatting and was cancelled when a temp-file cleanup was refused — after it had already written the fix. Tirion is now told not to run formatters, linters or `npx` and runs with `npm_config_offline=true`; a committed diff is verified even when Tirion exits non-zero. `seg` and `seE` were blocked by the coverage guard because tests did not exercise the changed lines.

**Defects the live run exposed in the crew itself** are fixed after the run: normal within-shift tick skips were labelled "Resumed from a previous run"; a stored Tirion outcome rendered as `([object Object])`; the report timeline showed only the last 14 lines instead of the 12 work ticks; failed slots were never refilled (`NIGHTSHIFT_MAX_ATTEMPTS` backfill now). The original `MORNING_REPORT.md` is kept unedited; [`MORNING_REPORT.regenerated.md`](./runs/2026-12-21/MORNING_REPORT.regenerated.md) is the same data through the earlier post-run renderer and is also left unedited.

**Which code produced this log.** The shift started from commit **`03a474a`** (`log served model routes and tick time`, 21 Dec 00:31 IST, 161 tests). `d4d0181` (00:33 IST) only recorded the start time in `README.md` and `docs/OVERNIGHT_RUN.md` while the shift was already running; it changed no code. Two later commits change runtime behaviour during or after the run: **`34c47de`** (`fix review input, slot backfill and report wording`, 11:24 IST) — fix-first 32k Reviewer input, keeping and verifying a committed diff when Tirion exits non-zero, npm-offline/prompt guard against Prettier detours, failed-slot backfill, within-shift vs crash-resume report wording, compact work-tick timeline, readable Tirion outcomes — and **`4a41dbb`** (`use the shift clock for tick schedule timestamps`) — `tick` now advances the schedule from the same clock the shift injects, removing a real-clock race that could make one tick look early/late in CI. After the run, **`a8fb6af`** (`show wall-clock date in morning report heading`) changed the report heading to use the real wall-clock UTC date (with a note when it differs from the logical `--date` label), so a report generated after midnight does not look like the previous day. `e6eee13`, `d5bcc64`, `0c184c5`, `fbf4a75`, `e4b54a9` and `614cfd3` only add evidence, docs or the dashboard plan; `6006b6e` is a test-only adjustment for the new heading, and `a0cec44` only updates README authorship/draft-PR wording and a stale line in `docs/RUN_NOTES.md`. The docs-only commits `96cfff1` and `d6b9cee` add architecture/review documentation and saved schedule evidence only, and a later docs-only commit updates the README findings/snapshots and documentation path placeholders. Four further **post-run behaviour commits**, all written by Tirion in its desktop app on camera and listed in [Post-run findings](#post-run-findings), changed the crew after the run: **`b4bc60f`** (allowlist the test-command environment), **`61413ac`** (fail closed when the fix path guard cannot read the git diff), **`03c6b95`** (require the Tirion sandbox preflight and explicit flags) and **`432cbba`** (fix morning-report wording, draft PR links, scanned total and characterization notes). None of these change the saved run evidence; a judge cloning `main` therefore runs the hardened crew, not the exact launch commit, and the raw log and checkpoints in `runs/2026-12-21*` were written by `03a474a` and are unedited. `git checkout 03a474a` reproduces the launch version. A later commit adds the static dashboard generator (`src/dashboard.ts`, `src/dashboard.test.ts`, CLI wiring and generated `docs/index.html`); it reads `runs/` read-only and does not change the evidence.

**Disclosures.** The Mac ran on battery for part of the night, and the GitHub and OpenRouter dashboards were checked read-only during the run. Neither touched the agents, their inputs or their state, and nothing under `runs/` or `.omega/` from that night was edited. The shift was not killed or restarted; the pull-the-plug test is a separate short run — see [`docs/PLUG_TEST.md`](./docs/PLUG_TEST.md).

---

## Post-run findings

The 21 December run and the hardening after it exposed these findings. The saved evidence under `runs/` is intentionally untouched: neither the raw log nor the original or regenerated reports were edited.

- **Test-env secret exposure (confirmed by canary).** The test command inherited the parent environment, so a test child could see crew secrets such as `SONAR_TOKEN`, `GH_TOKEN`, `OPENROUTER_API_KEY`, `DISCORD_WEBHOOK_URL` and arbitrary parent variables. Fixed in `b4bc60f`: `runTests` now spawns the configured test command with an explicit safe allowlist environment, while `runCommand` keeps the parent environment for git and gh.
- **Fail-open path guard.** When git could not report the committed diff, `guardFixPaths` treated the committed path list as empty and could return `ok: true`. Fixed in `61413ac`: unreadable git state fails closed with a reason; verify records `path-check-failed`, does not run tests or open a PR, and commit/characterization reject with a clear `PathCheckError` instead of an empty denial.
- **Tirion sandbox default is now explicit and fail-closed.** The 21 Dec run used defaults (no explicit `--access`/`--shell-sandbox`, so default workspace access and best-effort shell sandbox). Fixed in `03c6b95`: every prompt runs with `--access workspace --shell-sandbox required` after a bounded `tirion doctor` preflight that requires a `sandbox` check with `status: "ok"` and `required_mode_supported: true`; failures return `sandbox-unavailable` before any prompt and are not retried.
- **Report wording, draft PR links, scanned total and characterization notes.** Fixed in `432cbba`: needs-attention wording distinguishes `tests not run` from `tests failed`; draft PR URLs are preserved in saved results and recovered from `pr.draft` log events; the scan metric shows `first N of M` using Sonar's reported total; and characterization files or notes appear for needs-attention as well as fixed issues.
- **Coverage rule C was SKIPPED after measurement.** The proposed new coverage rule C was checked against all 12 outcomes from the 21 Dec run and measured to change **0 of 12** outcomes, so it was deliberately skipped and no code was written for it.
- **Saved reports are not edited.** The raw log, results, original `MORNING_REPORT.md` and `MORNING_REPORT.regenerated.md` under `runs/` remain as recorded; these findings and the report fixes are documented here instead.

## Who this is for (and evidence the backlog is real)

The user is a maintainer of a small public repository who has a SonarQube backlog and no nights to spend on it. That is not a hypothetical: maintainers describe this exact backlog in public, and the pattern is always the same — new-code gates keep `main` clean-ish while the existing backlog never gets touched.

| Evidence | What it shows |
|---|---|
| [Azure/azure-sdk-for-java #31340](https://github.com/Azure/azure-sdk-for-java/issues/31340) — opened Oct 2022, closed as not planned in Oct 2024 after two years inactive | "Now there are 331 code smells"; the reporter estimates 7 man-days; a contributor later fixes 10 by hand in one day (PR #35069). |
| [scottschreckengaust/e2e-ministack #170](https://github.com/scottschreckengaust/e2e-ministack/issues/170) — opened and resolved in Jul 2026 | A tracked backlog of 24 SonarQube findings that had to be cleared before the project could flip its report-only scan to an enforcing gate. |
| [visions-of-shuyi ADR-0071](https://github.com/ibasho-corp/visions-of-shuyi/blob/main/docs/adr/0071-sonar-backlog-becomes-batched-github-issues.md) | "Its quality gate grades new code only, so what is already on `main` is never looked at" — 51 open findings, all code smells, turned into batched issues. |
| [Sonar: how we cleared our backlog](https://www.sonarsource.com/blog/how-we-cleared-our-backlog-with-sonarqube-remediation-agent) | Sonar's own team: "Every engineering team has a backlog of known issues, and most have carried it for years"; 2,447 issues fixed across three core repositories, each verified with SonarQube analysis before the PR. "The hard part is proving the fix is right." |

That last point is the design thesis here: a fix is only worth a maintainer's morning if it arrives with proof. In the default `pullRequest` mode, a draft PR opens during verification so SonarQube Cloud can analyse it (the Free plan analyses PRs, not branches). The PR is marked ready only after the Reviewer approves the diff, tests pass, the coverage guard confirms the tests exercise the changed lines, the quality gate on that PR's analysis is green, and a `sonar_after` re-query confirms the fixed rule is no longer reported. The crew never merges. For refactoring rules (`S3776` cognitive complexity, `S3358` nested ternaries) the crew first asks Tirion for characterization tests that pass on the unchanged code and commits them alone as `test: characterize <issue> before the fix`; Tirion's fix follows as the second commit, `fix(sonar): <issue>`, and both commits ship in the same PR. The Reviewer sees the characterization test diff and the pending fix diff, and the PR body and morning report name the test files from the first commit. The wider proof-carrying spec (per-issue evidence JSON, explicit bug-mode test updates) is in [`docs/PROOF_CARRYING_FIXES.md`](./docs/PROOF_CARRYING_FIXES.md), with what is and is not built noted at the top.

---

## How it works

```text
          ┌──────────────────────────── Warden · `npm run shift` ────────────────────────────┐
          │  stays alive for the night · wakes every 60s · runs a full night every 15 min      │
          └──────────────────────────────────────┬────────────────────────────────────────────┘
                                                 │ due?
                                                 ▼
   SonarQube Cloud  ──GET /api/issues/search──▶  Scout
   (open code smells,                            │  rejects vulnerabilities, hotspots, risky
    bugs, confirmed)                             │  wording; ranks and picks ≤ N per night
                                                 ▼
                                           plan.json  (.omega/nights/<date>/)
                                                 │
                                                 ▼   one Omega AgentWorkflowRunner per issue
          ┌──────────────────────────── Omega workflow (checkpointed every step) ───────────────────────────┐
          │ issue ─▶ prepare_branch ─▶ characterize ─▶ tirion_fix ─▶ diff_pending ─▶ Review ─▶ commit_push │
          │                                                                │ reject                            │
          │                                                                ▼                                   │
          │                                                publish (stays unready) ◀──┘                         │
          │                                                                                                    │
          │ commit_push (fix commit) ─▶ verify_issue (tests, coverage guard, draft PR gate, sonar_after) ─▶ publish │
          │                         └─▶ draft PR marked ready only if review=APPROVE, tests pass, gate=OK, sonar_after=clear │
          └────────────────────────────────────────────────────────────────────────────────────────────────────┘
                                                 │
                                                 ▼
                                 MORNING_REPORT.md  +  runs/<UTC day>.jsonl
```

### The crew

| Role | What it does | How it runs |
|---|---|---|
| **Warden** | Owns the night: lock, shift loop, interval schedule, PR budget, and the final report. | `src/night.ts`, `src/tick.ts`, `src/shift.ts` |
| **Scout** | Pulls open `BUG` / `CODE_SMELL` issues for the project, filters out anything security-flavoured, normalises file paths, and refreshes the nightly plan as new issues appear. | `src/tools/sonar.ts`, `planNight` |
| **Fixer** | Preflights the sandbox with `tirion doctor --json --only sandbox --no-repo-profile --no-update-check`, failing closed (`sandbox-unavailable`, no prompt, no retry) unless the `sandbox` check is `ok` with `required_mode_supported: true`, then hands one issue to Tirion's headless CLI (`tirion --prompt … --format result-json --prompt-permission-mode fail-on-ask --access workspace --shell-sandbox required`) and captures the structured result. For refactoring rules (`S3776`, `S3358`) it first asks Tirion for test-only characterization tests that pass on the unchanged code, commits them as `test: characterize <issue> before the fix`, then asks for the fix commit. | `src/tools/tirion.ts`, Omega tool steps `characterize`, `tirion_fix` |
| **Reviewer** | The **only LLM agent** in the workflow: an Omega agent (its own model, no tools) that reads the issue and `git diff` and replies `APPROVE` or `REJECT: <reason>`. Anything else counts as a rejection. | Omega `agentStep`, `buildReviewer` |
| **Verifier** | Runs the configured test command on the fix branch, applies the coverage guard, then in the default `pullRequest` gate mode opens a draft PR, polls the quality gate of that PR's analysis, and re-queries the fixed rule (`sonar_after`). In `branch` gate mode it polls the branch gate instead. | `runTests`, `waitForGate`, `countRuleIssues`, Omega tool step `verify_issue` |
| **Scribe** | Marks the draft PR ready with `gh` once verification passes and the Reviewer approved (or opens a PR in branch mode), records every result atomically, and renders `MORNING_REPORT.md` plus optional Slack/Discord notifications. | `src/tools/gitops.ts`, `src/report.ts` |

Only the **Reviewer** is an Omega LLM agent. **Tirion** is an external headless coding agent invoked by the Fixer stage. **Warden, Scout, Fixer, Verifier and Scribe** are deterministic TypeScript workflow stages/modules, not LLM agents.

Every step of the per-issue workflow is an **Omega tool step** except `review`, which is the workflow's single **agent step**. Each step is idempotent so a crash-and-resume never repeats finished work or opens duplicate PRs.

### Why the Warden is the clock, not `omega durable-task`

Omega's own docs say the quiet part out loud: *"nothing in the open-source packages runs schedules on a clock — cron, a systemd timer or your platform's scheduler calls these commands."* Something has to own the night, so the Warden is that clock. The split is deliberate:

- **The unit of work is a workflow, not a single agent run.** Omega's durability table maps "a graph of fixed steps" to **workflow checkpoints**, which is exactly what each issue is (`prepare_branch → characterize → tirion_fix → diff → review → commit → verify → publish`). `omega durable-task` queues an *agent spec*, which cannot express that graph.
- **The budget is global, not per run.** `NIGHTSHIFT_MAX_PRS` and the PR budget have to hold across every issue in the night, and two shifts must never race on one working copy. A per-run queue worker cannot enforce either; the Warden's lock and budget can.
- **The schedule file is the same shape as recipe 41.** `nightly.schedule.json` holds `scheduleId`, `taskId`, `intervalMs` and `lastRunAt`; a tick is due when `lastRunAt + intervalMs` has passed, and the epoch is the UTC night, so a repeated or late tick cannot start the same night twice.

In one sentence for a judge: *Omega deliberately leaves the clock to cron; the Warden is that cron, and every unit it starts is an Omega checkpointed workflow.*

### Why this hits the top rung of the Good / Better / Best ladder

- **Good:** built with Tirion; the workflow runs on Omega.
- **Better:** the Omega workflow reads SonarQube results and acts on them.
- **Best:** every code change goes through Tirion. In the default `pullRequest` mode the crew opens a **draft** PR before the gate (SonarQube Cloud's Free plan analyses PRs), marks it ready only after tests pass, the PR's quality gate is `OK`, `sonar_after` is clear and the Reviewer has approved, and it **never merges anything**.

---

## Pull-the-plug durability

This is the part the crew was designed around. A kill at any point is safe:

| Mechanism | Where |
|---|---|
| Per-issue Omega workflow with a checkpoint saved after every superstep (`workflow.checkpointed` → `.tmp` + rename) | `src/workflow.ts` |
| Resume from the saved checkpoint with `runner.resume(workflow, input, { checkpoint })`, never re-running finished nodes | `runIssue` in `src/workflow.ts` |
| Atomic JSON writes for plan, schedule, issue results and checkpoints | `src/state.ts` |
| Issue-keyed idempotency: a finished issue is cached and skipped; deterministic branch name `nightshift/<issue>`; existing PR is found and reused | `src/state.ts`, `src/tools/gitops.ts` |
| Durable schedule: if the process dies mid-night, `activeDate` stays set and the next `tick`/`shift` resumes the same night | `src/tick.ts` |
| Locks honour only a live PID within the stale window; a crashed process's lock is reclaimed | `acquireLock` in `src/night.ts` |
| Run log is append-only JSONL (`runs/<UTC day>.jsonl`) with a timestamp on every event | `src/logger.ts` |

**Try the pull-the-plug test offline in ~15–20 seconds** (no keys, no network; fresh clone at `99ceb09` took 1.3 s to install, 5.3 s to reach the kill and 1.9 s to restart — ~7.2 s total):

```bash
npm install
rm -rf .demo-plug .demo-plug-1.out .demo-plug-2.out

# 1. Start slowly so there is time to kill mid-issue. Use `node --import tsx` (not `npx tsx`)
#    so $! is the real CLI process; killing an npx wrapper leaves the child running.
NIGHTSHIFT_DEMO_STEP_MS=900 node --import tsx src/cli.ts demo --root .demo-plug --date 2026-12-22 > .demo-plug-1.out 2>&1 &
PID=$!

# 2. Wait until issue 1 is finished and issue 2 has a checkpoint, then pull the plug.
while ! { [ -f .demo-plug/.omega/nights/2026-12-22/results/mock-issue-1.json ] && [ -f .demo-plug/.omega/nights/2026-12-22/checkpoints/mock-issue-2.json ]; }; do sleep 0.2; done
sleep 1
kill -9 $PID
wait $PID 2>/dev/null || true
echo "killed pid $PID"
tail -n 1 .demo-plug/runs/2026-12-22.jsonl | cut -c1-200

# 3. Restart. Finished issue 1 is skipped; in-flight issue 2 resumes from its checkpoint.
NIGHTSHIFT_DEMO_STEP_MS=100 node --import tsx src/cli.ts demo --root .demo-plug --date 2026-12-22 > .demo-plug-2.out 2>&1
grep -E "RESUME|issue.resume|tick skipped" .demo-plug-2.out .demo-plug/runs/2026-12-22.jsonl | cut -c1-260
```

Expected: the second run prints `RESUME mock-issue-2 from superstep …`, the report timeline says `RESUME skipped 1 finished issue(s), continuing with 2 pending`, and `.demo-plug/MORNING_REPORT.md` still has **2 fixed, 1 needs attention** with one result per issue. Finished steps do not repeat; the in-flight step reruns from its last checkpoint and is idempotent (no duplicate commit, branch or PR). The automated version lives in [`src/plug.test.ts`](./src/plug.test.ts): it spawns the real CLI, sends `SIGKILL` after the commit checkpoint, restarts, and asserts from the run log that earlier nodes were not re-run and that every issue has exactly one result. A live 2-issue variant is in [`docs/PLUG_TEST.md`](./docs/PLUG_TEST.md).

---

## Quick start

**Prerequisites:** Node.js ≥ 22.18, `git`, the [`gh` CLI](https://cli.github.com) logged in (`gh auth status`), [Tirion](https://tirioncode.com) (`tirion --version`), and optionally the Omega CLI (`npm i -g @future-agi/omega`).

```bash
npm install
cp .env.example .env      # fill in for live runs; the demo needs nothing
npm run demo              # offline mock night → ./.demo (no model, git, GitHub or SonarQube calls)
npm test                  # 200 unit/integration tests, includes dashboard and the real kill-and-resume test
npm run test:coverage     # also writes coverage/lcov.info for SonarQube
npm run dashboard         # rebuild the static docs/index.html from runs/ (read-only, offline)
```

### Going live (one paid API key for both tools)

1. **Create a public GitHub repo** and push this project to `main`.
2. **SonarQube Cloud — region and plan.** This repo's `.env` and `sonar-project.properties` default to the **US region** (`SONAR_REGION=us`, host `https://sonarqube.us`). Other regions: `eu` → `https://sonarcloud.io`, `au` → `https://sonarqube.au`. `SONAR_HOST_URL` overrides the host derived from the region if you ever need a custom one. Sign up in your region and leave the quality gate on the default **Sonar way** — do not edit or weaken it.
   - **Free plan** (what this repo currently uses): only the main branch is analysed automatically, but **pull requests targeting `main` are analysed**. That is why the crew's default gate mode is `pullRequest`: it opens a **draft PR**, reads the gate of that PR's analysis with `pullRequest=<PR number>`, and marks the PR ready only when the gate is green. The draft PR is left open when verification fails so you can inspect it.
   - **OSS plan** (free for public repositories, "Get SonarQube for OSS"): adds **branch analysis**, so you can set `NIGHTSHIFT_GATE_MODE=branch` and have `verify_issue` poll `branch=<name>` instead. In branch mode a normal PR is opened after the gate passes.
   - **Trial / paid plan**: full branch and PR analysis for 14 days, after which the project falls back to the Free-plan limits above.
3. **Turn Automatic Analysis off.** In the project: *Administration → Analysis Method → Automatic Analysis* **off**. CI-based analysis and Automatic Analysis cannot both run on the same project. Then copy the project key and organization key from your region's UI into `.env` (`SONAR_PROJECT_KEY`, `SONAR_ORGANIZATION`) and `sonar-project.properties`, and generate a **project-scoped** token (*Project → Administration → Security*) into `SONAR_TOKEN`.
4. **GitHub Actions secret**: add `SONAR_TOKEN` under *Settings → Secrets and variables → Actions*. The workflow in [`.github/workflows/ci.yml`](./.github/workflows/ci.yml) runs typecheck, tests with coverage, verifies `coverage/lcov.info` exists, the SonarQube scan (with `SONAR_REGION: us`) and the quality-gate check on every push, on every pull request targeting `main` (opened, synchronize, reopened), or manually via *Actions → CI + SonarQube → Run workflow*. The gate action does not read `SONAR_REGION`, so it gets `SONAR_HOST_URL: https://sonarqube.us` explicitly.

   **Check the first real analysis before a long run:** push to `main`, watch the workflow run, then confirm the gate endpoint answers on the US host: `GET https://sonarqube.us/api/qualitygates/project_status?projectKey=<key>&branch=main` (a `projectStatus.status` other than `NONE` means the analysis landed). In `pullRequest` mode, open a draft PR and check the same endpoint with `pullRequest=<number>` instead of `branch=`.
5. **Model key**: put `OPENROUTER_API_KEY` (or `OPENAI_API_KEY`, matching `OMEGA_MODEL=vendor:model`) in `.env`. Configure the same provider once for Tirion:
   ```bash
   tirion auth set openrouter --value "$OPENROUTER_API_KEY"
   ```
6. **Check everything without spending tokens**:
   ```bash
   npm run doctor
   ```

### Running a night

```bash
npm run plan                 # scan SonarQube and write tonight's plan
npm run run                  # work through the plan
npm run resume               # same as run; resumes any unfinished issue from its checkpoint
npm run tick                 # durable: runs a night if due, otherwise heartbeats and exits
npm run shift -- --hours 6   # stay on shift for 6 hours, ticking every 15 min by default (NIGHTSHIFT_INTERVAL_MS)
```

A 6-hour shift should contain six hours of *work and heartbeats*, not five hours of "nothing to do". Set the pacing **after the first SonarQube scan**, from the real number of safe findings (N):

```bash
# aim for a 6.5-hour window (390 min) so a timestamp rounding never lands under 6h
# interval_ms = floor(390 / N) minutes * 60,000
NIGHTSHIFT_ISSUES_PER_RUN=1      # one issue per tick; the rest stay queued
NIGHTSHIFT_MAX_ISSUES=<N>        # equal to the real safe findings, not a guess
NIGHTSHIFT_INTERVAL_MS=<spread>  # e.g. N=8 -> 48 min; N=5 -> 78 min; cap at 390 min for N=1
NIGHTSHIFT_ISSUE_SPACING_MS=5000
```

With that, each tick either does one issue or writes a `tick.idle` heartbeat, and `night.resume` on every tick after the first shows exactly how many finished issues were skipped.

For an unattended run on a laptop, run the shift from a **separate clone** so your working copy stays free for docs and demos, and keep the machine awake:

```bash
git clone https://github.com/<you>/<repo> ../nightshift-worker && cd ../nightshift-worker
cp ../<repo>/.env .env
caffeinate -dimsu nohup npx tsx src/cli.ts shift --date 2026-12-21 --hours 6.5 --json > runs/shift.out 2>&1 &
```

If the machine is not trustworthy for six hours (battery, sleep, Wi-Fi), move the same command to a cheap VPS instead: `git clone`, copy `.env`, `nohup` the shift, and `scp` the `runs/` and `MORNING_REPORT.md` evidence back. A dropped laptop costs the whole qualification; a $5 VPS does not.

The worker clone commits only code fixes: `runs/`, `.omega/`, `.demo/`, `MORNING_REPORT.md`, `nightly.schedule.json`, `coverage/` and `dist/` are excluded from every fix commit by git pathspecs, so PRs contain only the fix. Copy `runs/*.jsonl` and `MORNING_REPORT.md` back into the main repo and commit them as evidence.

**Kill and restart for real:** `kill -9 <shift pid>` (or close the terminal; use `node --import tsx` rather than `npx tsx` so you kill the actual CLI process). Then `npx tsx src/cli.ts shift --hours 6` again in the same clone — the in-flight night keeps its `activeDate`, unfinished issues resume from their last checkpointed step, and finished issues are never redone. Finished steps do not repeat; the in-flight step reruns from its last checkpoint and is idempotent.

---

## What you wake up to

- **`MORNING_REPORT.md`** — every fixed issue with its PR link, gate result, Reviewer verdict, characterization files and Tirion's own summary; every issue that needs attention with the branch left behind, draft PR links (including historical recovery from `pr.draft` log events), characterization files or notes, and honest test wording (`tests not run` when verification was skipped, `tests failed` only when tests actually ran and failed); what is still queued; the scan metric (`first N of M` when Sonar reported more than the page cap); and a timeline built from the run log.
- **`docs/index.html`** — the static one-page morning dashboard generated from `runs/` by `npm run dashboard`: summary metrics, work-tick timeline with collapsed idle heartbeats, PR cards, needs-a-human list, resume evidence, exact Reviewer cost, separately labelled external spend and raw-log links. Self-contained, offline, no CDN, no secrets or private paths; published at [shreepalgoyal.github.io/nightshift-crew](https://shreepalgoyal.github.io/nightshift-crew/).
- **`runs/<night date>.jsonl`** — one JSON object per event (`shift.start`, `tick.idle`, `tick.due`, `scout.plan`, `scout.refresh`, `issue.start`, `issue.resume`, `workflow.checkpointed`, `tirion.characterize.start`, `tirion.characterize.done`, `characterization.commit`, `characterization.rejected`, `git.commit`, `tirion.fix.done`, `verify.done`, `issue.published`, `report.written`, `shift.stop`, …). `--date YYYY-MM-DD` names the state directory and log file for the night (defaults to the current UTC day). Every line written during a tick carries `tickAt`, and `tirion.*.done` / `reviewer.call` lines record the configured provider and model plus the upstream provider/model that served each call. Heartbeats from `shift` are timestamped proof the crew was alive unattended. `NIGHTSHIFT_EXCLUDE_ISSUE_KEYS` keeps earlier validation issues out of a fresh plan.

### Safety rails (it is safe to leave alone)

- **Security issues are never auto-fixed.** Vulnerabilities, hotspots, and rule messages mentioning secrets, credentials, injection, auth, crypto or similar are filtered out by `isSafeToFix` and left for a human.
- **Reviewer is fail-closed, and gets the fix before the tests.** Only a reply whose first word is `APPROVE` counts (minor markdown decoration tolerated). Empty, ambiguous, errored or timed-out reviews reject the diff; the branch stays for you, and in `pullRequest` mode the draft PR stays open but is never marked ready. The review prompt puts the pending fix diff first under a 32,000-character budget, then the committed characterization tests, with the changed-file list at the top (`composeReviewDiff`), so a large test file can never hide the production change.
- **Nothing ships on a red gate.** `verify_issue` runs tests first; if they fail, the gate is not even polled. In the default `pullRequest` mode it opens a **draft** PR, waits for the quality gate of that PR's analysis, and re-queries the fixed rule (`sonar_after`); the PR is marked ready only when the gate is `OK` and the rule is no longer reported. A failed draft PR is left open for a human and never marked ready.
- **A fork can never open PRs against its upstream parent.** Every `gh pr list/create/ready/edit` call passes `--repo` with the configured `GITHUB_REPO`, and live PR commands refuse to run when `GITHUB_REPO` is empty. In a fork, set `GITHUB_REPO` (and the `origin` remote) to your fork, e.g. `shreepalgoyal/tgen`, not the upstream owner/name.
- **The coverage guard blocks dead tests, not every untested line.** After tests pass, the coverage guard intersects the branch diff with `coverage/lcov.info` and refuses (`uncharacterized`, with the offending `file:line` in the run log) any changed executable line that is instrumented with **zero hits**; a missing coverage report fails closed, while deletion-only or comment-only changes are not blocked. Lines that never appear in lcov at all are treated as non-executable and pass the deterministic guard, so SonarQube's new-code coverage condition (≥80%) is the backstop for those.
- **Protected paths are refused before tests run.** A pending or committed diff that touches `.github/**`, any lockfile (`package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml`, `bun.lock`, `bun.lockb`), any `package.json`, or `sonar-project.properties` is refused as `path-refused` before anything is committed or pushed. `verify_issue` checks the same denylist before running the test command or opening a draft PR, because a same-repo PR workflow can read Actions secrets and install scripts/lockfiles can execute code during verification. Covered by unit and integration tests.
- **Two commits, tests first, only for the two refactoring rules.** Before fixing `S3776` or `S3358`, Tirion adds characterization tests that must pass on the unchanged code; the crew commits them alone as `test: characterize <issue> before the fix` (refusing any non-test file), then commits the fix as `fix(sonar): <issue>`. Other rules (`S7740`, `S107`, `S7721`) get a one-commit fix with no characterization step. The branch is pushed only after the fix commit exists, the Reviewer sees both the test diff and the pending fix, and the PR body and morning report list the characterization test files. A failed or empty characterization attempt is logged and leaves no files behind; the coverage guard still decides whether the fix is publishable. Mock mode simulates the test commit.
- **Scout mixes the night's rules.** Safe issues from cognitive-complexity (`S3776`) and nested-ternary (`S3358`) rules are picked first because they are exactly what characterization tests protect; other rules fill the middle and rename-only `S7726` findings go last. No rule may take more than `floor(maxIssues / 3)` of a night (4 of 12), so the log is not a pile of renames.
- **Tirion's sandbox is explicit and fails closed.** Before every headless session the Fixer runs `tirion doctor --json --only sandbox --no-repo-profile --no-update-check`; if the doctor check named `sandbox` is not `status: "ok"` with `required_mode_supported: true`, the crew refuses to launch Tirion (`sandbox-unavailable`, no prompt, no retry). Prompt sessions run with `--access workspace`, `--shell-sandbox required`, and `--prompt-permission-mode fail-on-ask`. **What is isolated:** the OS shell sandbox backend (`macos-sandbox-exec` on this Mac) in required mode, with a deny-default Seatbelt filesystem + network policy for sandboxed commands; fail-on-ask permission mode; explicit workspace access; and crew secrets withheld from Tirion. **What is not isolated:** Tirion's own model provider calls still need outbound network and the provider key; the shell sandbox is not a VM or container and applies to commands; workspace access allows editing files in the repo; and the crew still never merges. **The 21 Dec overnight run used the defaults** (no explicit `--access`/`--shell-sandbox`, so default workspace access and best-effort shell sandbox) because these flags and the preflight were added after the run.
- **Tirion never sees crew secrets.** The child process environment strips `SONAR_TOKEN`, `GITHUB_TOKEN`, `GH_TOKEN`, chat webhooks, while keeping the model provider key it needs for its own provider calls.
- **No stuck runs and no silent detours.** Tirion runs with `--access workspace`, `--shell-sandbox required`, `--prompt-permission-mode fail-on-ask`, `npm_config_offline=true`, and instructions not to run formatters, linters, `npx`, or network commands; exit code 75 (provider connection lost) is retried (`TIRION_RETRIES`, default 2), while sandbox preflight failures are never retried and fail closed before prompting; failed steps return shaped results rather than crashing the workflow; the Reviewer's agent errors fall back to a rejection. A Tirion run that exits non-zero after writing a diff is still verified, because tests, the coverage guard, the gate and the Reviewer decide what ships.
- **Failed slots get backfilled, with a cap.** When an issue fails or is refused, later ticks pull a fresh safe issue from the Scout list into the freed slot while the plan is under `NIGHTSHIFT_MAX_ATTEMPTS` (default 2× `NIGHTSHIFT_MAX_ISSUES`); rule caps count only issues still waiting, so one bad rule cannot eat the night or loop forever.
- **One crew at a time.** A PID-aware lock prevents two shifts from racing on the same working copy, and reclaims locks left by dead processes.

---

## Repository layout

```text
src/
  cli.ts              commands: plan, run, resume, tick, shift, report, status, doctor, demo, dashboard
  config.ts           env/.env config + live validation
  night.ts            Warden: lock, plan refresh, runNight orchestration
  rules.ts            rule ranking helpers (preferred refactoring rules, renames last)
  tick.ts             durable interval schedule (nightly.schedule.json)
  shift.ts            long-running supervisor loop + signal handling + heartbeats
  workflow.ts         Omega workflow, Reviewer agent, checkpoint saver, per-issue tools
  report.ts           MORNING_REPORT.md renderer + Slack/Discord notifications
  dashboard.ts        static morning dashboard generator (reads runs/ read-only)
  state.ts            paths, atomic JSON writes, issue results, plan types
  logger.ts           append-only JSONL run log
  tools/
    sonar.ts          SonarQube issue search, safety filter, quality gate polling
    tirion.ts         headless Tirion runner (env filtering, result-json parsing, retry, prompts)
    gitops.ts         branch, characterization/fix commits, tests, PR creation and mark-ready
    coverage.ts       coverage guard over lcov + branch diff
  *.test.ts           unit + integration tests (incl. plug.test.ts real SIGKILL resume)
.github/workflows/ci.yml   typecheck + tests with coverage + SonarQube scan + gate check
sonar-project.properties   SonarQube Cloud config (Sonar way gate, unchanged)
.env.example               every setting, no secrets
runs/                      run log evidence committed after live shifts
MORNING_REPORT.md          latest morning report from a live shift
docs/index.html            generated morning dashboard (GitHub Pages)
docs/DASHBOARD_PLAN.md     dashboard spec, implementation notes and tests
```

### Configuration

All settings are environment variables documented in [`.env.example`](./.env.example). The most important:

| Variable | Default | Purpose |
|---|---|---|
| `OMEGA_MODEL` | unset (live) / `echo` (mock) | `vendor:model` for Omega (e.g. `openrouter:openai/gpt-4o-mini`) |
| `NIGHTSHIFT_REVIEWER_MODEL` | `OMEGA_MODEL` | Optional cheaper model for the Reviewer agent |
| `SONAR_REGION` / `SONAR_HOST_URL` | `us` → `https://sonarqube.us` | SonarQube Cloud region (`us`, `eu`, `au`) and optional host override |
| `NIGHTSHIFT_GATE_MODE` | `pullRequest` | `pullRequest`: gate of the draft PR's analysis (Free plan); `branch`: branch gate (OSS/paid plan) |
| `SONAR_TOKEN`, `SONAR_PROJECT_KEY`, `SONAR_ORGANIZATION` | — | SonarQube Cloud access |
| `GITHUB_REPO` | `GITHUB_REPOSITORY` | `owner/name` the crew pushes branches and PRs to |
| `NIGHTSHIFT_TEST_COMMAND` | `npm run test:coverage --silent` | Verifier test command on each fix branch (must write the lcov report) |
| `NIGHTSHIFT_COVERAGE_GUARD` / `NIGHTSHIFT_LCOV_PATH` | `true` / `coverage/lcov.info` | Refuse a fix whose changed lines are not exercised by tests |
| `NIGHTSHIFT_MAX_ISSUES` / `NIGHTSHIFT_MAX_ATTEMPTS` / `NIGHTSHIFT_MAX_PRS` | `8` / `16` (2×maxIssues) / `3` | Active slots per night, total attempts including backfilled failures, PR cap |
| `NIGHTSHIFT_ISSUES_PER_RUN` / `NIGHTSHIFT_ISSUE_SPACING_MS` | `0` / `0` | Pacing: issues per tick (0 = all) and delay between issues |
| `NIGHTSHIFT_INTERVAL_MS` / `NIGHTSHIFT_POLL_MS` | `900000` / `60000` | Shift tick interval and wake-up poll |
| `NIGHTSHIFT_GATE_TIMEOUT_MS` / `NIGHTSHIFT_GATE_INTERVAL_MS` | `600000` / `20000` | Quality-gate polling budget |
| `TIRION_BIN`, `TIRION_TIMEOUT_MS`, `TIRION_RETRIES` | `tirion`, `1200000`, `2` | Tirion worker settings |

The `--mock` flag forces the offline mode (echo model, no git/network calls) regardless of `.env`, which is how the demo and plug test run keyless.

---

## Verification

```bash
npm run typecheck        # strict TypeScript, no errors
npm run test:coverage    # 189 tests across 16 files; ~92.69% statements, ~94.27% lines at 432cbba
```

Test and coverage counts are snapshots by commit: **`2eb0e1e`** = 156 tests, 91.8% statements / 93.4% lines; **`e4b54a9`** = 174 tests, 92.7% / 94.3%; **`6006b6e`** = 176 tests, 92.71% / 94.35%; **`b4bc60f`** (test-env allowlist) = 177 tests; **`61413ac`** (fail-closed path guard) = 179 tests; **`03c6b95`** (sandbox preflight) = 181 tests; **`432cbba`** (current code, report fixes; CI run [`50755197306`](https://github.com/shreepalgoyal/nightshift-crew/actions/runs/50755197306) green, SonarQube gate OK) = 189 tests, 92.69% / 94.27%.

The suite covers config validation (including region → host mapping and gate mode), the issue safety filter, SonarQube API parsing for both `branch` and `pullRequest` gate targets, `sonar_after` re-queries, draft-PR creation and mark-ready, Tirion process handling (parsing, timeout, retries, secret filtering), the live two-commit characterization flow against a real temporary repository and a fake Tirion binary (test commit first, resume reuse, non-test/empty/failed/failing-test/commit-failure rejections, reviewer diff), git operations against a real temporary repository with a bare remote (pathspec exclusions, protected paths, idempotent commits and pushes, PR reuse via a fake `gh`), the nightly pacing and resume ledger, the live coverage guard (missing report, unreadable diff, uncovered changed lines, and the disabled path), schedule/tick/shift durability, report rendering and notifications, CLI commands, and the end-to-end **SIGKILL → restart → resume** scenario.

---

## Live SonarQube projects

| SonarQube Cloud project | Repository | What it is |
|---|---|---|
| [`shreepalgoyal_nightshift-crew`](https://sonarqube.us/project/overview?id=shreepalgoyal_nightshift-crew) | [`shreepalgoyal/nightshift-crew`](https://github.com/shreepalgoyal/nightshift-crew) (`main`) | This crew repository. |
| [`shreepalgoyal_tgen`](https://sonarqube.us/project/overview?id=shreepalgoyal_tgen) | [`shreepalgoyal/tgen`](https://github.com/shreepalgoyal/tgen) (`master`) | Target fork of the MIT-licensed [`schalkt/tgen`](https://github.com/schalkt/tgen). The fork keeps the upstream `LICENSE` and credit and only adds c8 coverage, a CI workflow, and Sonar settings; the generator source is unchanged. `demo/**` is excluded from analysis. |

Neither project edited the **Sonar way** quality gate or the new-code definition (`previous_version`), and no quality-profile rule was edited.

**Disclosed profile change (organisation-level, JavaScript only):** the fork project `shreepalgoyal_tgen` is analyzed with SonarQube Cloud's built-in **Sonar way comprehensive** profile (481 JavaScript rules; the profile that replaces the former *Sonar way* — see [SonarQube Cloud built-in quality profiles](https://docs.sonarsource.com/sonarqube-cloud/standards/managing-quality-profiles/built-in-quality-profiles)). The organisation's JavaScript default was originally **Sonar way core** (257 rules), which reported 0 issues on the fork, while the upstream `schalkt_tgen` project uses the comprehensive ruleset. The project-level profile association API returned `Organization ... is not allowed to perform this action`, so on 20 Dec 2026 the organisation's **JavaScript default profile** was switched from `Sonar way core` to the built-in `Sonar way comprehensive`. No rules, quality gate, or new-code setting were changed, and the crew repository (which has no `.js` files) stays on the TypeScript `Sonar way core` profile. This affects JavaScript projects in the `shreepalgoyal` organisation; it can be reverted by setting the JavaScript default back to `Sonar way core` in the SonarQube Cloud UI. No further Sonar settings will be changed without owner approval.

---

## Real run log

<!-- LIVE_RESULTS_START -->
**Evidence as of 21 Dec 2026 (after the overnight run):**

- **Crew repo (`2eb0e1e`, `main`)** — CI run [`50664902007`](https://github.com/shreepalgoyal/nightshift-crew/actions/runs/50664902007) passed. SonarQube gate **OK**, **0 open issues**, new-code coverage 86.2%. 156 tests pass across 16 files; local coverage 91.8% statements / 93.4% lines. The six findings from the first `main` analysis were fixed in manual headless Tirion sessions recorded in `runs/manual-tirion-2026-12-20.json` (commits `fe810ff`, `0c991e1`); the autonomous crew intentionally refuses security issues, so those fixes were invoked manually.
- **Target fork (`679cb9f`, `master`)** — CI run [`50663011135`](https://github.com/shreepalgoyal/tgen/actions/runs/50663011135) passed. SonarQube gate **OK**, **212 open code smells** in `src/` (all 212 accepted by `isSafeToFix`; 190 on lines covered locally by `coverage/lcov.info`), coverage 81.3%, overall branch name in SonarQube is `master`.
- **Live validation, issue 9 (`AaKUp_PWnoqXZKuEVsfX`, S7740, `src/tgen-generator.js:3`)** — one-commit fix, [`shreepalgoyal/tgen#1`](https://github.com/shreepalgoyal/tgen/pull/1) marked ready: PR gate **OK**, `sonar_after` clear (S7740 no longer reported), PR CI run [`50663858060`](https://github.com/shreepalgoyal/tgen/actions/runs/50663858060) passed. Nothing merged.
- **Live validation, issue 10 (`AaKUp_PWnoqXZKuEVsfj`, S3776, `src/tgen-generator.js:1343`)** — two-commit characterization flow, [`shreepalgoyal/tgen#2`](https://github.com/shreepalgoyal/tgen/pull/2) marked ready: first commit `2c89205 test: characterize AaKUp_PWnoqXZKuEVsfj before the fix` (7 tests in `test/test.js`, passing on unchanged code), second commit `d252b97 fix(sonar): AaKUp_PWnoqXZKuEVsfj` (extracts `applyItemDefaults`). PR gate **OK** (new-code coverage 100.0%), PR open issues **0** (S3776 gone from the PR), PR CI run [`50665123424`](https://github.com/shreepalgoyal/tgen/actions/runs/50665123424) passed. Mutation check on the fixed branch: skipping the `shape` default in `applyItemDefaults` turned the new characterization test red (`fills missing effect defaults while keeping supplied values`), so the tests are not decorative; the coverage guard reported every changed executable line covered. Nothing merged.
- **Overnight unattended shift — completed `2026-12-21 00:32:35 → 07:02:35 IST` (`2026-12-20T19:02:35.594Z` → `2026-12-21T01:32:35.598Z`), 6.500 h, exited on its own (`reason: "duration"`, 0 errors).** Logical night `2026-12-21`, raw log [`runs/2026-12-21.jsonl`](./runs/2026-12-21.jsonl), target fork `shreepalgoyal/tgen` on `master`. Command: `caffeinate -dimsu nohup npx tsx src/cli.ts shift --date 2026-12-21 --hours 6.5 --json > runs/shift.out 2>&1 &`. Result: 12 issues attempted, 8 PRs opened (#3–#10), 6 marked ready after PR gate `OK` + `sonar_after` clear + Reviewer approval, 2 drafts refused by the Reviewer (#5, #10), 4 runs without a PR, nothing merged. OpenRouter spend for the night: **~$0.056** ($0.089320 total after vs $0.033279 before). Evidence bundle, hashes and the 12-call review-input audit: [`runs/2026-12-21/README.md`](./runs/2026-12-21/README.md). Original report: [`runs/2026-12-21/MORNING_REPORT.md`](./runs/2026-12-21/MORNING_REPORT.md); same data through the fixed renderer: [`runs/2026-12-21/MORNING_REPORT.regenerated.md`](./runs/2026-12-21/MORNING_REPORT.regenerated.md). See [`docs/OVERNIGHT_RUN.md`](./docs/OVERNIGHT_RUN.md).
- **Pull-the-plug test** — deterministic offline script and live 2-issue variant in [`docs/PLUG_TEST.md`](./docs/PLUG_TEST.md); the automated SIGKILL → restart → resume test runs in `npm test` (`src/plug.test.ts`). It is a separate run and does not replace or alter the 6.5-hour log. The live variant was run earlier on 21 Dec 2026 and is kept in [`runs/2026-12-22/`](./runs/2026-12-22/README.md); the `2026-12-22` filenames and `date` fields are the logical night label passed with `--date`, and every actual timestamp inside is on 21 Dec 2026 UTC (`2026-12-21T06:01Z` onward).
<!-- LIVE_RESULTS_END -->

---

## AI tools used

Per the hackathon rules, every AI tool used to build this project is listed here.

### AI tools used besides Tirion

- **OpenCode (with DeepSeek V4 Flash)** — the main non-Tirion coding assistant. It wrote the initial scaffold, tests and docs, the pre-run crew hardening, the earlier post-run OpenCode crew fixes (review input budget, slot backfill, offline npm guard, wall-clock report heading, dashboard plan and this README), and the dashboard implementation (`src/dashboard.ts`, `src/dashboard.test.ts`, CLI wiring and generated `docs/index.html`). For the four on-camera hardening commits `b4bc60f`, `61413ac`, `03c6b95` and `432cbba`, Tirion wrote the code, tests and README updates in its desktop app while OpenCode only relayed prompts, ran the checks, and committed/pushed; OpenCode wrote the follow-up docs cleanup. At the `614cfd3` snapshot it has **27 full commits and the OpenCode share of the mixed commit `64d63e4`**: **+23,917/−312 lines** across all files in the 27 full commits, plus **+522/−51** from the rest of `64d63e4`; inside `src/**` (code and tests) that is **+6,615/−212 plus +508/−49 = +7,123/−261**. The full-commit total includes 14,115 added lines of crew-generated evidence checked into `runs/` and 1,941 added lines of `package-lock.json`. Later docs and dashboard commits are not in that snapshot. It did not write any fix in the target repository.
- **Claude (Anthropic)** — used in chat on 21 December 2026 for planning, audit and review advice (rubric check, authorship and demo feedback, README and submission wording). It wrote no repository code or commits.
- **ElevenLabs** — generated the voiceover audio for the demo video from the demo narration script. It wrote no repository code, commits or run evidence.
- **Omega (Future AGI)** — the agent runtime the crew's nightly work runs on; the Reviewer agent is an Omega agent. Model calls used OpenRouter `deepseek/deepseek-v4.1-flash-1214`.
- **SonarQube Cloud** — static analysis and the quality gate on `main` and every fix branch; not a coding assistant.

### Primary coding agent: Tirion (Sonar)

- **Crew repository:** Tirion wrote **12 full commits** — `75c796c`, `45345f1`, `df7e1c5`, `2dc0f6b`, `9f9a8fe`, `3e8f2da` (headless sessions recorded in their commit messages), `fe810ff`, `0c991e1` (manual headless sessions recorded in `runs/manual-tirion-2026-12-20.json` and `runs/manual-tirion-2026-12-20-followup.json`), and the four post-run hardening commits `b4bc60f`, `61413ac`, `03c6b95`, `432cbba` (written by Tirion in its desktop app on 21 December 2026 on camera; OpenCode only ran checks and committed/pushed them). It also co-wrote the draft-PR helpers and tests in `src/tools/gitops.ts` and `src/tools/gitops.test.ts` in the mixed commit `64d63e4`. The first eight full commits total **+1,894/−56 lines** across all files (**+758/−53** in `src/**`), of which 1,133 lines are the two saved session logs; the four post-run commits add **+784/−65 lines** across all files (**+766/−59** in `src/**`), bringing the 12 full commits to **+2,678/−121** across all files (**+1,524/−112** in `src/**`); including its `64d63e4` share (+132/−4, all in `src/**`), its `src/**` contribution is **+1,656/−116**.
- **Target fork `shreepalgoyal/tgen`:** every code commit in PRs #1–#12 — validation fixes #1–#2, overnight autonomous fixes #3–#10, and pull-the-plug-test fixes #11–#12 — was written by Tirion in headless sessions; GitHub commit stats for those 12 PRs total **22 commits, +2,068/−353 lines**. Session ids, durations and summaries are in [`runs/2026-12-21/results/`](./runs/2026-12-21/results/), [`runs/2026-12-22/results/`](./runs/2026-12-22/results/) and the two manual-session logs; no fix was hand-edited afterwards.
- **How the counts were computed:** `git log --numstat` on `main` at commit **`614cfd3`** (36 commits, before the docs commit that records this table); commit attribution comes from the commit bodies and `docs/RUN_NOTES.md`; `64d63e4` is split by the two files its commit message attributes to Tirion. Fork stats are GitHub API sums of commit additions/deletions for PRs #1–#12. The four post-run Tirion commits `b4bc60f`–`432cbba` and later OpenCode docs/test commits are not included in the `614cfd3` snapshot; the four are counted separately above with `git show --numstat`.

No employer code, data or secrets were used. Every live run log is produced by the crew described above.

## License

[MIT](./LICENSE)
