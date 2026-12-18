# Night Shift Crew — an overnight SonarQube tech-debt crew

**Tirion fixes. Omega keeps going. SonarQube decides.**

Night Shift Crew is an autonomous overnight agent crew that reads open issues from **SonarQube Cloud**, gives the safe ones to **Tirion** to fix, verifies every fix with the test suite and the **SonarQube quality gate**, and opens a pull request **only when the gate is green**. In the morning you get a `MORNING_REPORT.md` — what shipped, what failed, and what needs a human.

Built for the **[Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift)** (WeMakeDevs × Sonar × Future AGI) on the *Tech Debt Night Crew* idea.

- **Tirion** (Sonar's coding agent) writes every code fix in headless mode.
- **Omega** (Future AGI's agent runtime) orchestrates each issue as a crash-safe workflow on a durable `AgentWorkflowRunner`, with a Reviewer agent that has to approve Tirion's diff before anything is committed.
- **SonarQube** is both the source of work and the judge of every fix.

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
          │ issue ─▶ prepare_branch ─▶ tirion_fix ─▶ diff_pending ─▶ Review (Omega LLM agent) ─▶ commit_push │
          │                                                                │ reject                            │
          │                                                                ▼                                   │
          │                                                publish (no PR) ◀──┘                               │
          │                                                                                                    │
          │ commit_push ─▶ verify_issue ─▶ publish ─▶ PR opened only if review=APPROVE, tests pass, gate=OK    │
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
| **Fixer** | Hands one issue to Tirion's headless CLI (`tirion --prompt … --format result-json --prompt-permission-mode fail-on-ask`) and captures the structured result. | `src/tools/tirion.ts`, Omega tool step `tirion_fix` |
| **Reviewer** | An **Omega agent** (its own model, no tools) that reads the issue and `git diff` and replies `APPROVE` or `REJECT: <reason>`. Anything else counts as a rejection. | Omega `agentStep`, `buildReviewer` |
| **Verifier** | Runs the configured test command on the fix branch, then polls the SonarQube quality gate for that branch until it leaves `NONE`. | `runTests`, `waitForGate`, Omega tool step `verify_issue` |
| **Scribe** | Opens the PR with `gh` (idempotent on retry), records every result atomically, and renders `MORNING_REPORT.md` plus optional Slack/Discord notifications. | `src/tools/gitops.ts`, `src/report.ts` |

Every step of the per-issue workflow is an **Omega tool step** or **agent step**. Each step is idempotent so a crash-and-resume never repeats finished work or opens duplicate PRs.

### Why this hits the top rung of the Good / Better / Best ladder

- **Good:** built with Tirion, agents run on Omega.
- **Better:** Omega agents read SonarQube results and act on them.
- **Best:** every code change goes through Tirion, and **nothing opens a PR unless the SonarQube quality gate passes**.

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

**Try it offline in ~30 seconds** (no keys, no network):

```bash
npm install
# terminal 1: run the demo slowly so you can kill it mid-issue
NIGHTSHIFT_DEMO_STEP_MS=800 npx tsx src/cli.ts demo --root .demo
# wait until .demo/.omega/nights/<today>/checkpoints/mock-issue-1.json shows next: ["verify"], then:
kill -9 <pid>          # or Ctrl-\ / Activity Monitor → Force Quit
# terminal 2: restart
npx tsx src/cli.ts demo --root .demo
```

The second run logs `issue.resume` with the superstep and `next: ["verify"]`, finishes only the remaining steps for issue 1, continues with issues 2 and 3, and writes `.demo/MORNING_REPORT.md` with the resume line in the timeline. The automated version of this test lives in [`src/plug.test.ts`](./src/plug.test.ts): it spawns the real CLI, sends `SIGKILL` after the commit checkpoint, restarts, and asserts from the run log that earlier nodes were not re-run and that every issue has exactly one result.

---

## Quick start

**Prerequisites:** Node.js ≥ 22.18, `git`, the [`gh` CLI](https://cli.github.com) logged in (`gh auth status`), [Tirion](https://tirioncode.com) (`tirion --version`), and optionally the Omega CLI (`npm i -g @future-agi/omega`).

```bash
npm install
cp .env.example .env      # fill in for live runs; the demo needs nothing
npm run demo              # offline mock night → ./.demo (no model, git, GitHub or SonarQube calls)
npm test                  # 91 unit/integration tests, includes the real kill-and-resume test
npm run test:coverage     # also writes coverage/lcov.info for SonarQube
```

### Going live (one paid API key for both tools)

1. **Create a public GitHub repo** and push this project to `main`.
2. **SonarQube Cloud**: sign up with GitHub at <https://sonarcloud.io>, import the repo, leave the quality gate on the default **Sonar way**. Copy the project key and organization key into `.env` (`SONAR_PROJECT_KEY`, `SONAR_ORGANIZATION`) and `sonar-project.properties`, generate a token (`My Account → Security → Generate Tokens`) into `SONAR_TOKEN`.
3. **GitHub Actions secret**: add `SONAR_TOKEN` under *Settings → Secrets and variables → Actions*. The workflow in [`.github/workflows/ci.yml`](./.github/workflows/ci.yml) runs typecheck, tests with coverage, the SonarQube scan, and the quality-gate check on every push. Pushes to fix branches therefore produce a branch gate result for the crew to poll.
4. **Model key**: put `OPENROUTER_API_KEY` (or `OPENAI_API_KEY`, matching `OMEGA_MODEL=vendor:model`) in `.env`. Configure the same provider once for Tirion:
   ```bash
   tirion auth set openrouter --value "$OPENROUTER_API_KEY"
   ```
5. **Check everything without spending tokens**:
   ```bash
   npm run doctor
   ```

### Running a night

```bash
npm run plan                 # scan SonarQube and write tonight's plan
npm run run                  # work through the plan
npm run resume               # same as run; resumes any unfinished issue from its checkpoint
npm run tick                 # durable: runs a night if due, otherwise heartbeats and exits
npm run shift -- --hours 6   # stay on shift for 6 hours, ticking every 15 min, logging heartbeats
```

For an unattended run on a laptop, run the shift from a **separate clone** so your working copy stays free for docs and demos, and keep the machine awake:

```bash
git clone https://github.com/<you>/<repo> ../nightshift-worker && cd ../nightshift-worker
cp ../<repo>/.env .env
caffeinate -dimsu nohup npx tsx src/cli.ts shift --hours 6 --json > runs/shift.out 2>&1 &
```

The worker clone commits only code fixes: `runs/`, `.omega/`, `.demo/`, `MORNING_REPORT.md`, `nightly.schedule.json`, `coverage/` and `dist/` are excluded from every fix commit by git pathspecs, so PRs contain only the fix. Copy `runs/*.jsonl` and `MORNING_REPORT.md` back into the main repo and commit them as evidence.

**Kill and restart for real:** `kill -9 <shift pid>` (or close the terminal). Then `npx tsx src/cli.ts shift --hours 6` again in the same clone — the in-flight night keeps its `activeDate`, unfinished issues resume from their last checkpointed step, and finished issues are never redone.

---

## What you wake up to

- **`MORNING_REPORT.md`** — every fixed issue with its PR link, gate result, Reviewer verdict and Tirion's own summary; every issue that needs attention with the branch left behind; what is still queued; and a timeline built from the run log.
- **`runs/<UTC day>.jsonl`** — one JSON object per event (`shift.start`, `tick.idle`, `tick.due`, `scout.plan`, `scout.refresh`, `issue.start`, `issue.resume`, `workflow.checkpointed`, `git.commit`, `tirion.fix.done`, `verify.done`, `issue.published`, `report.written`, `shift.stop`, …). Heartbeats from `shift` are timestamped proof the crew was alive unattended.

### Safety rails (it is safe to leave alone)

- **Security issues are never auto-fixed.** Vulnerabilities, hotspots, and rule messages mentioning secrets, credentials, injection, auth, crypto or similar are filtered out by `isSafeToFix` and left for a human.
- **Reviewer is fail-closed.** Only a reply whose first word is `APPROVE` counts (minor markdown decoration tolerated). Empty, ambiguous, errored or timed-out reviews reject the diff; the branch stays for you and no PR is opened.
- **Nothing ships on a red gate.** `verify_issue` runs tests first; if they fail, the gate is not even polled. A PR opens only when tests pass, the branch gate is `OK`, and the nightly PR cap (`NIGHTSHIFT_MAX_PRS`, default 3) is not reached.
- **Tirion never sees crew secrets.** The child process environment strips `SONAR_TOKEN`, `GITHUB_TOKEN`, `GH_TOKEN`, chat webhooks, while keeping the model provider key it needs.
- **No stuck runs.** Tirion exit code 75 (provider connection lost) is retried (`TIRION_RETRIES`, default 2); failed steps return shaped results rather than crashing the workflow; the Reviewer's agent errors fall back to a rejection.
- **One crew at a time.** A PID-aware lock prevents two shifts from racing on the same working copy, and reclaims locks left by dead processes.

---

## Repository layout

```text
src/
  cli.ts              commands: plan, run, resume, tick, shift, report, status, doctor, demo
  config.ts           env/.env config + live validation
  night.ts            Warden: lock, plan refresh, runNight orchestration
  tick.ts             durable interval schedule (nightly.schedule.json)
  shift.ts            long-running supervisor loop + signal handling + heartbeats
  workflow.ts         Omega workflow, Reviewer agent, checkpoint saver, per-issue tools
  report.ts           MORNING_REPORT.md renderer + Slack/Discord notifications
  state.ts            paths, atomic JSON writes, issue results, plan types
  logger.ts           append-only JSONL run log
  tools/
    sonar.ts          SonarQube issue search, safety filter, quality gate polling
    tirion.ts         headless Tirion runner (env filtering, result-json parsing, retry)
    gitops.ts         branch, commit/push, tests, idempotent PR creation
  *.test.ts           unit + integration tests (incl. plug.test.ts real SIGKILL resume)
.github/workflows/ci.yml   typecheck + tests with coverage + SonarQube scan + gate check
sonar-project.properties   SonarQube Cloud config (Sonar way gate, unchanged)
.env.example               every setting, no secrets
runs/                      run log evidence committed after live shifts
MORNING_REPORT.md          latest morning report from a live shift
```

### Configuration

All settings are environment variables documented in [`.env.example`](./.env.example). The most important:

| Variable | Default | Purpose |
|---|---|---|
| `OMEGA_MODEL` | unset (live) / `echo` (mock) | `vendor:model` for Omega (e.g. `openrouter:openai/gpt-4o-mini`) |
| `NIGHTSHIFT_REVIEWER_MODEL` | `OMEGA_MODEL` | Optional cheaper model for the Reviewer agent |
| `SONAR_TOKEN`, `SONAR_PROJECT_KEY`, `SONAR_ORGANIZATION` | — | SonarQube Cloud access |
| `GITHUB_REPO` | `GITHUB_REPOSITORY` | `owner/name` the crew pushes branches and PRs to |
| `NIGHTSHIFT_TEST_COMMAND` | `npm test --silent` | Verifier test command on each fix branch |
| `NIGHTSHIFT_MAX_ISSUES` / `NIGHTSHIFT_MAX_PRS` | `8` / `3` | Nightly budget caps |
| `NIGHTSHIFT_INTERVAL_MS` / `NIGHTSHIFT_POLL_MS` | `900000` / `60000` | Shift tick interval and wake-up poll |
| `NIGHTSHIFT_GATE_TIMEOUT_MS` / `NIGHTSHIFT_GATE_INTERVAL_MS` | `600000` / `20000` | Quality-gate polling budget |
| `TIRION_BIN`, `TIRION_TIMEOUT_MS`, `TIRION_RETRIES` | `tirion`, `1200000`, `2` | Tirion worker settings |

The `--mock` flag forces the offline mode (echo model, no git/network calls) regardless of `.env`, which is how the demo and plug test run keyless.

---

## Verification

```bash
npm run typecheck        # strict TypeScript, no errors
npm run test:coverage    # 91 tests across 12 files; ~92% statements, ~93% lines
```

The suite covers config validation, the issue safety filter, SonarQube API parsing and gate polling, Tirion process handling (parsing, timeout, retries, secret filtering), git operations against a real temporary repository with a bare remote (pathspec exclusions, idempotent commits and pushes, PR reuse via a fake `gh`), schedule/tick/shift durability, report rendering and notifications, CLI commands, and the end-to-end **SIGKILL → restart → resume** scenario.

---

## Real run log

<!-- LIVE_RESULTS_START -->
_Live shift results (run log in `runs/`, links to real SonarQube issues fixed, PRs opened, and quality gate status) are added here after the overnight run._
<!-- LIVE_RESULTS_END -->

---

## AI tools disclosure

Per the hackathon rules, here is every AI tool used to build this project and how:

- **Tirion (Sonar)** — the primary coding agent. _This section is updated with the concrete commits and fixes Tirion made while building and running the crew._
- **Omega (Future AGI)** — the agent runtime the crew's nightly work runs on.
- **OpenCode (with DeepSeek V4 Flash)** — used during the hackathon as a scaffolding and documentation assistant to draft the initial project skeleton, tests and this README before Tirion took over building on the repository.
- **SonarQube Cloud** — static analysis and the quality gate on `main` and every fix branch.

No employer code, data or secrets were used. Every live run log is produced by the crew described above.

## License

[MIT](./LICENSE)
