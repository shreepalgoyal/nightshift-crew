# Proof-carrying fixes

> Status (21 Dec 2026): core proof-carrying flow built. `characterize` is an Omega tool step before `tirion_fix`: for `S3776`/`S3358` it asks Tirion for test-only characterization tests, runs the suite on the unchanged code, and commits them alone as `test: characterize <issue> before the fix` (refusing non-test files; reusing an existing commit on resume). The fix follows as `fix(sonar): <issue>`; the Reviewer sees the characterization test diff plus the pending fix diff; tests, coverage guard, draft-PR quality gate, and `sonar_after` all run before the PR is marked ready; the PR body and morning report record the characterization files. Not built from the wider spec below: explicit bug-mode test updates and `behavior_check`, per-issue `.omega/.../evidence/<issue>.json` and the `fixed`/`needs_human`/`refused` buckets and reason enum, configurable characterization attempts/timeout, and the fourth mock uncharacterizable issue.
> Goal: make every overnight fix carry checkable evidence, so a judge (or a real team) can trust it without re-running the night.

## 1. The contract

A fix only counts if it carries all of the following:

1. A **characterization test** exists that pins the current behaviour of the affected code, and it **passes on the unmodified baseline**.
2. **Tirion** applies the fix without weakening or deleting that test (except the explicit bug-mode update below).
3. The characterization test **still passes after the fix** (smell mode), or the fix **explicitly updates it and the reviewer approves the change** (bug mode).
4. The **full test suite** passes on the fix branch.
5. The **SonarQube rule is no longer reported** for the changed component on the fix branch (before/after check, not just "the gate is green").
6. The **quality gate** of the analysed pull request (default `pullRequest` mode) or branch (`branch` mode) is `OK` under the untouched **Sonar way** gate.
7. The **Reviewer agent** replies `APPROVE`.

Anything else becomes `needs_human` or `refused` with a reason. No PR is opened.

## 2. Two modes (this is the important part)

| Issue type | Behaviour rule | Characterization test | Evidence |
|---|---|---|---|
| `CODE_SMELL` | Must be behaviour-preserving | Written on baseline, **must not change**, must pass before and after | `behavior_check: PASS (test unchanged)` |
| `BUG` | Behaviour intentionally changes | Written on baseline to pin the **current (buggy)** behaviour, then **updated by the fix** to pin the corrected behaviour | `behavior_check: PASS (test updated, intentional)` + test diff in the evidence |

Without this split the crew would refuse every real bug fix, because the test that pins buggy behaviour would correctly fail after the fix.

## 3. Workflow delta

Current per-issue workflow: `prepare_branch → tirion_fix → diff_pending → review → commit_push → verify_issue → publish_issue`.

New workflow:

| Step | Type | Change |
|---|---|---|
| `prepare_branch` | tool | unchanged |
| `characterize` | **new tool step** (Tirion call #1) | Ask Tirion to write one focused characterization test. Test-only change. Must pass on baseline. |
| `baseline_commit` | **new tool step** | Commit the test alone: `test: characterize <issue>`. This commit is the proof the test passed before the fix. |
| `tirion_fix` | tool | Prompt includes: do not weaken the characterization test; smell mode must keep it unchanged; bug mode must update it and say why. |
| `diff_pending` | tool | Capture production diff and test diff separately. |
| `review` | Omega agent | Reviewer sees the issue, the production diff **and** the test diff. It must confirm the test is meaningful (asserts observable behaviour, not a tautology) and that any test change is justified. |
| `commit_push` | tool | Commit the fix: `fix: <issue>`. Push branch with both commits. |
| `verify_issue` | tool | Order: characterization test → full suite → rule-gone check → quality gate. |
| `publish_issue` | tool | PR body includes the evidence block. |

Two commits on the branch (`test:` then `fix:`) give the demo a clean story: "here is the behaviour pinned, here is the fix that keeps it."

## 4. Characterization test contract

What Tirion must produce in the `characterize` step:

- **Exactly one** new test file, or one new test block in the existing suite for the affected symbol. No production code changes.
- Asserts on **observable behaviour** (return value, thrown error, emitted output, persisted state). No `expect(true).toBe(true)`, no whole-object snapshots unless the object is small and stable, no mocking away the unit under test.
- Runs in the repo's existing runner and **passes on the baseline within the configured timeout**.
- **Covers the changed file**: line coverage for that file must be > 0 in the coverage report (guard against a tautological test that never executes the target).
- At most `NIGHTSHIFT_CHARACTERIZE_ATTEMPTS` attempts (default 2). If Tirion cannot produce a passing, covering test, the issue becomes `needs_human: cannot_characterize` and **no fix is attempted**.

Reviewer checks in `review`:

- The test diff is non-trivial and asserts behaviour.
- The test is not weakened or deleted by the fix (smell mode).
- Any test change in bug mode is justified by the issue and pins the corrected behaviour.

## 5. Evidence block

Emitted into the PR body and into `MORNING_REPORT.md` for every fixed issue:

```markdown
<!-- nightshift:evidence
issue: AZ-1234
rule: typescript:S3776 — Cognitive Complexity of functions should not be too high
location: src/billing/quote.ts:88
mode: smell
baseline_test: src/billing/quote.test.ts (commit 4f2a1c9) PASS
fix_commit: 9b31e77
files_changed: 1 (src/billing/quote.ts)
behavior_check: PASS (test unchanged)
sonar_after: rule typescript:S3776 absent on nightshift/AZ-1234 (present on main at src/billing/quote.ts:88)
gate: OK — Sonar way
tests: `npm test --silent` PASS (94 tests)
reviewer: APPROVE — extract function, no behaviour change observed
resume: none
cost: <only if the provider reports usage; omit rather than estimate>
-->
```

Rules for the block:

- One field per line, stable keys, parseable by the report generator.
- `sonar_after` is a **re-query** of `/api/issues/search` for the branch + component + rule, not an inference from the gate.
- `cost` is included only when the provider/runner actually reports token usage. Never estimate or invent it.

## 6. Refused / needs a human

Every issue ends in one of three buckets: `fixed`, `needs_human`, `refused`. Reason enum:

`security` · `cannot_characterize` · `behavior_changed` · `tests_failed` · `rule_still_present` · `gate_failed` · `review_rejected` · `budget_cap` · `tirion_error` · `timeout`

`MORNING_REPORT.md` gets a **Refused / needs a human** table: issue, reason, branch left behind, one-line next action. This is the honesty section the organisers explicitly asked for.

## 7. Data model and files

- `.omega/nights/<date>/evidence/<issue>.json` — atomic write, one file per issue, schema mirrors the evidence block.
- Issue result gains `bucket` (`fixed` / `needs_human` / `refused`) and `reason`.
- `runs/<UTC day>.jsonl` gains events: `characterize.start`, `characterize.done`, `characterize.failed`, `baseline.commit`, `verify.behavior`, `verify.rule_absent`.
- Checkpointing: the `characterize` step is a normal Omega step, so a crash resumes after it. On resume, an existing baseline test that still passes is reused, not regenerated.

## 8. Configuration

| Variable | Default | Purpose |
|---|---|---|
| `NIGHTSHIFT_CHARACTERIZE` | `1` (live), `1` (mock) | Enable the characterization step |
| `NIGHTSHIFT_CHARACTERIZE_ATTEMPTS` | `2` | Tirion attempts to produce a passing test |
| `NIGHTSHIFT_REQUIRE_TEST_COVERAGE` | `1` | Require the test to cover the changed file |
| `NIGHTSHIFT_CHARACTERIZE_TIMEOUT_MS` | `600000` | Budget for the test-writing call |

Mock mode simulates the step and adds a fourth canned issue that **cannot be characterized**, so the demo shows the refused bucket, not just green fixes.

## 9. Honest failure modes

- **Tautological test** → coverage guard + reviewer must reject it. This is the main risk; do not skip the guard.
- **Flaky test** → run the baseline test twice; if it is not stable, `needs_human: cannot_characterize`.
- **Bug mode abuse** → the reviewer must see and justify the test diff; a bug fix that rewrites the test without a reason is a rejection.
- **Cost** → one extra Tirion invocation per issue (roughly +30–50% tokens). Keep `NIGHTSHIFT_MAX_ISSUES` low and use a cheap model for the Reviewer.
- **Time** → adds a few minutes per issue; irrelevant to a 6-hour shift.
- **Coverage on new code** → if a messy sample app is added as a fix target, its new lines must also meet Sonar way's new-code coverage, or `main` will fail the gate.

## 10. Tirion task prompt

```text
Read docs/PROOF_CARRYING_FIXES.md and implement it in this repository.

Constraints:
- Do not change the SonarQube quality gate or sonar-project.properties gate settings.
- Do not weaken or delete existing tests.
- Keep `npm run typecheck` and `npm test` green after every commit.
- Work in small commits; commit the spec updates separately from code.

Tasks, in order:
1. Add a `characterize` Omega tool step before `tirion_fix` in src/workflow.ts. It calls the existing headless Tirion runner with a test-only prompt, runs the produced test on the clean baseline, and fails closed.
2. Add `baseline_commit` so the characterization test is committed alone as `test: characterize <issue>`.
3. Update the `tirion_fix` prompt to protect the test (smell mode) or explicitly update it (bug mode).
4. Split the diff capture into production diff and test diff, and pass both to the Reviewer agent.
5. Extend `verify_issue`: characterization test → full suite → re-query SonarQube for the rule on the branch → quality gate.
6. Write the evidence block into the PR body and into .omega/nights/<date>/evidence/<issue>.json (atomic write).
7. Add the `fixed` / `needs_human` / `refused` buckets and the reason enum to the report, with a Refused table in MORNING_REPORT.md.
8. Add the new config values, mock simulation, and a fourth mock issue that cannot be characterized.
9. Add tests for every new step, including resume-after-crash and a tautological-test rejection.
10. Update README with the proof-carrying story and the evidence-block example.

Plan first, then implement. Report what you changed and any place where the spec is ambiguous.
```
