# Dashboard plan — static one-page night report

Status: **built** (22 Dec 2026). `src/dashboard.ts`, `src/dashboard.test.ts`, the `dashboard` CLI command and `npm run dashboard` generate [`docs/index.html`](./index.html), published at <https://shreepalgoyal.github.io/nightshift-crew/>. The generator was written by OpenCode (DeepSeek V4 Flash) in code; the original on-camera Tirion build order at the bottom was not executed and is kept for reference only.

## Goal

Generate a single, deterministic, self-contained HTML page from the run artifacts, so a judge can open it
offline by double-clicking or visit the GitHub Pages link. No LLM, no server, no external CDN, no secrets,
no private paths.

The page answers: what did the crew do overnight, which PRs are ready, what did the gate and Reviewer say,
what needs a human, where did it resume, and what did it cost.

## Inputs (read-only)

For every logical night `<date>` discovered under `runs/`:

- `runs/<date>.jsonl` — append-only event log (authoritative timestamps, tick groups, reviewer usage,
  resume events, PR draft events, verify/gate results).
- `runs/<date>/plan.json` — scanned/picked issues, base branch, logical label.
- `runs/<date>/results/*.json` — one final `IssueResult` per issue (outcome, notes, Reviewer reply,
  changed files, PR URL, Tirion session summary).
- `runs/<date>/checkpoints/*.json` — Omega workflow checkpoint; `nodes.diff.content.diff` is the exact
  review input, so its length and the captured diff are the review-input size.
- Optional external spend note (for example the documented OpenRouter night spend in
  `docs/OVERNIGHT_RUN.md`). Show it labelled as measured externally; the JSONL only records
  `reviewer.call.usage.providerReportedCost`, so never calculate or invent Tirion/OpenRouter cost from
  tokens.

Do not edit anything under `runs/` to build the page.

## Page contents

1. **Header and big numbers** — repository, base branch, logical night label vs real wall-clock date range
   in UTC, shift duration, issues attempted, PRs opened, PRs marked ready, drafts refused, no-PR outcomes.
2. **Timeline of work ticks** — group events by `tickAt`; collapse `tick.idle` heartbeats into one
   "N idle heartbeats" row; keep each work tick with its time, issue key, Scout pick, Tirion duration,
   Reviewer verdict, gate status, PR link and final outcome. Show `night.resume` / `issue.resume` markers
   distinctly, including checkpoint superstep and completed/next steps. Do not call a normal within-shift
   skip a crash resume; only mark `restarted: true` when the log shows a real interrupted night.
3. **PR cards** — one card per issue that opened a PR: PR number/link, ready vs draft state, branch,
   issue key/rule/file, gate status and `sonar_after`, Reviewer verdict (APPROVE or REJECT with reason),
   review-input size in characters from the saved checkpoint (plus changed-file count and characterization
   test files), Tirion duration/session summary, and the result note. Mark the top three ready PRs.
   PR #10 must read as an honest Reviewer refusal (gate OK, rule gone, Reviewer rejected `arguments[7]`);
   PR #5 must show that its review input was truncated before the fix reached the Reviewer.
4. **Needs a human** — every non-fixed outcome with its honest reason, branch, draft PR link if one exists,
   and what a person can do next. Include the two Reviewer-rejected drafts (#5, #10), the two
   `tirion-failed` runs (`sea`, `seq`), and the two coverage-guard `uncharacterized` runs (`seg`, `seE`).
5. **Resume evidence** — a compact strip listing the 21 Dec shift's clean 6.5 h span and the separate
   21 Dec logical-night-`2026-12-22` plug-test kill/restart: `night.resume` (`skippedFinished: 1`),
   `issue.resume` at superstep 2 (`completed: [issue, branch, characterize]`, `next: [fix]`), and the
   repeated in-flight `tirion.fix.start`. Wording: finished steps don't repeat; the in-flight step reruns
   from its checkpoint and is idempotent.
6. **Cost and evidence** — exact Reviewer cost summed from `reviewer.call.usage.providerReportedCost`;
   the externally measured OpenRouter spend for the 21 Dec overnight shift shown separately with its
   source; links to the raw JSONL log, `plan.json`, results, checkpoints and `MORNING_REPORT.md` on GitHub.
7. **Night switcher** — default `2026-12-21` (submitted 6.5 h run); include the separate `2026-12-22`
   plug test (real timestamps 21 Dec UTC) clearly labelled as extra evidence, never mixed into the
   submitted run.

The page must remain short enough to scan: summary first, cards/details after; long content in `<details>`.

## Implementation shape

- `src/dashboard.ts` — pure data collection and HTML rendering:
  - `loadDashboardData(runsDir, dates?)` reads only `runs/*.jsonl` and `runs/<date>/{plan,results,checkpoints}`.
  - `buildNightModel(...)` derives summary, work-tick timeline, issue/PR cards, needs-human list, resume
    markers and cost.
  - `renderDashboardHtml(model)` returns one complete HTML document: inline CSS, no external fonts/scripts/
    stylesheets; small inline JS only if needed for the night switcher. All dynamic text HTML-escaped.
- CLI: add a `dashboard` subcommand (`--runs runs --out docs/index.html`, optional `--date`), plus
  `npm run dashboard`.
- Output: `docs/index.html` (single file, opens by double-click offline).
- Keep selection/ordering deterministic: dates sorted, issues ordered by attempt order, stable key order,
  no current-time "generated at" clock in the document.

## Security and privacy

- Never read `.env` or secrets; never call the network during generation.
- Redact private paths (replace `/Users/<name>`, `/home/<name>`, `/private/var/...`, `C:\Users\...` with
  `<local>`); never emit webhook URLs, tokens, API keys or session secrets.
- Scan the generated HTML in tests for the same secret patterns used for the evidence bundle; fail the
  build if a token-like string, webhook URL or absolute home path appears.
- Escape every interpolated string (issue messages, Tirion summaries, reviewer reasons). No raw log event
  dumps; show curated fields only.

## Tests (`src/dashboard.test.ts`)

- Fixture run containing fixed PR, Reviewer-rejected draft, failed/no-PR, idle heartbeats, a resume marker
  and a checkpoint diff.
- Assert: counts; timeline groups ticks and collapses idle heartbeats; PR cards contain gate, sonar_after,
  Reviewer verdict and diff size; needs-human reasons include all non-fixed outcomes; resume markers only
  appear for real resumes; cost sum matches reviewer usage; raw-log links are present.
- Assert offline/self-contained: no external `src=`, `href=` stylesheet/script/font assets, no CDN.
- Assert redaction: a planted `/Users/...` path, fake token and webhook URL do not appear in output.
- Assert HTML escaping: a planted `<script>alert(1)</script>` is escaped.
- Assert deterministic output: rendering the same fixtures twice yields identical bytes.

## GitHub Pages

- Build `docs/index.html` in the crew repo and enable Pages from `main` `/docs` (Deploy from a branch).
  Public URL: `https://shreepalgoyal.github.io/nightshift-crew/`.
- Add the link near the top of `README.md` and in the submission form's morning-report field.
- Check the page in a private browser window (not logged in) and with Wi-Fi off by double-clicking the
  local `docs/index.html`.

## Implementation notes (22 Dec 2026)

- `src/dashboard.ts` implements `loadDashboardData`, `buildNightModel` / `buildDashboardModel`,
  `renderDashboardHtml`, `writeDashboard`, redaction and the fail-closed output scan.
- `npm run dashboard` regenerates `docs/index.html` from `runs/` with no network, model calls, secrets or
  edits to `runs/`. `--runs`, `--out` and `--date` override the inputs and default tab.
- `src/dashboard.test.ts` covers the fixture cases below; the real page renders both the `2026-12-21`
  overnight shift (default) and the separate `2026-12-22` plug test, with PR #5's 12,000-character
  truncation and PR #10's Reviewer refusal called out honestly.
- `runs/` was not modified. The generated file is committed at `docs/index.html`.
- Visual pass (22 Dec 2026): light editorial morning-report layout with a serif display face, system
  sans body (minimum 14 px), inline SVG icons, a night funnel (scanned → picked → attempted → PRs → ready),
  a shift ledger, direct "Review first" PR links, a SonarQube project link, a "never merges" stamp,
  cost-per-ready-PR note, hash/keyboard-accessible night tabs and print styles. Explanatory filler was
  cut; status colour is reserved for data and outcomes.

## Original on-camera build order (Tirion, not executed)

> Historical plan only: the dashboard was implemented by OpenCode after the video assets were assembled,
> not in an on-camera Tirion segment. These steps are kept for reference.

1. Show this plan and the evidence inputs; confirm `runs/` is untouched.
2. Ask Tirion to add tests first for the fixture cases, then implement `src/dashboard.ts` and the CLI
   wiring until tests and typecheck pass.
3. Generate `docs/index.html` from the real `runs/` bundles, open it locally, and walk through:
   PR #10 refusal, PR #5 input-truncation story, needs-a-human list, resume strip, cost, raw-log links.
4. Run the secret/path scan; commit with honest attribution for Tirion's implementation and OpenCode's
   plan/review. Then enable Pages and verify the public link in a private window.
