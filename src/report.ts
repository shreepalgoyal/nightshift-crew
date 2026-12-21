import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.js";
import type { RunLogger } from "./logger.js";
import { reportPath, type IssueResult, type NightPlan } from "./state.js";
import { outcomeField } from "./tools/tirion.js";

const OUTCOME_LABEL: Record<string, string> = {
  fixed: "PR opened",
  "tirion-failed": "Tirion could not finish the fix",
  "no-change": "Tirion made no change",
  "path-refused": "Refused: protected path in diff",
  "path-check-failed": "Path guard failed: could not check diff",
  "review-rejected": "Reviewer rejected the diff",
  "tests-failed": "Tests failed",
  "gate-failed": "SonarQube quality gate failed",
  "uncharacterized": "Test does not exercise the change",
  "pr-cap-reached": "Nightly PR cap reached",
  error: "Error while publishing"
};

function shortTime(iso: string): string {
  return iso.slice(11, 19);
}

interface LogEvent {
  at: string;
  kind: string;
  tickAt?: string;
  [key: string]: unknown;
}

function readLog(config: Config, date: string): LogEvent[] {
  const file = join(config.runsDir, `${date}.jsonl`);
  if (!existsSync(file)) return [];
  const events: LogEvent[] = [];
  for (const raw of readFileSync(file, "utf8").split("\n")) {
    if (!raw.trim()) continue;
    try {
      events.push(JSON.parse(raw) as LogEvent);
    } catch {
      // ignore a partial trailing line
    }
  }
  return events;
}

function field(event: LogEvent, key: string): string {
  return String(event[key] ?? "");
}

function humanDuration(ms: number): string {
  if (ms >= 60_000) return `${(ms / 60_000).toFixed(1)}m`;
  if (ms >= 1_000) return `${(ms / 1_000).toFixed(1)}s`;
  return `${ms}ms`;
}

function nightStartLine(event: LogEvent): string {
  return `${shortTime(event.at)} night shift started (model ${field(event, "model")}${event.mock ? ", mock" : ""})`;
}

function scoutLine(event: LogEvent): string {
  const total = field(event, "total");
  return `${shortTime(event.at)} Scout selected ${field(event, "selected")} of ${field(event, "scanned")} issues${total ? ` (${total} total)` : ""}`;
}

function resumeLine(event: LogEvent): string {
  const verb = event.restarted ? "RESUME skipped" : "tick skipped";
  return `${shortTime(event.at)} ${verb} ${field(event, "skippedFinished")} finished issue(s), continuing with ${field(event, "pending")} pending`;
}

type DraftPrUrls = Map<string, string> | Record<string, string>;

function draftPrUrlFor(map: DraftPrUrls | undefined, issueKey: string): string | null {
  if (!map) return null;
  if (map instanceof Map) return map.get(issueKey) ?? null;
  const url = map[issueKey];
  return typeof url === "string" && url ? url : null;
}

function testStatus(result: IssueResult): "not run" | "passed" | "failed" {
  if (result.testsRan === false) return "not run";
  if (result.testsRan === true) return result.testsOk ? "passed" : "failed";
  if (result.testsOk === false && result.gateStatus === "NOT_RUN" && result.tirion?.ok === false) return "not run";
  return result.testsOk ? "passed" : "failed";
}

function characterizationLine(result: IssueResult): string {
  const files = result.characterization?.files;
  if (files && files.length > 0) {
    return `  - Characterization tests (first commit): ${files.map((file) => `\`${file}\``).join(", ")}\n`;
  }
  const note = result.characterization?.note?.trim();
  if (note) return `  - Characterization: ${note}\n`;
  return "";
}

/** One line per meaningful step inside a single work tick. */
function workLines(events: LogEvent[]): string[] {
  const lines: string[] = [];
  const published = events.some((event) => event.kind === "issue.published");
  for (const event of events) {
    switch (event.kind) {
      case "issue.start":
        lines.push(`${shortTime(event.at)} issue ${field(event, "issueKey")} started (${field(event, "rule")})`);
        break;
      case "issue.resume":
        lines.push(`${shortTime(event.at)} RESUME ${field(event, "issueKey")} from superstep ${field(event, "superstep")}`);
        break;
      case "characterization.commit": {
        const files = Array.isArray(event.files) ? (event.files as string[]).map((file) => `\`${file}\``).join(", ") : "";
        if (files) lines.push(`${shortTime(event.at)} characterization tests committed: ${files}`);
        break;
      }
      case "tirion.fix.done":
        lines.push(
          `${shortTime(event.at)} Tirion ${field(event, "issueKey")} ok=${field(event, "ok")} ${humanDuration(Number(event.durationMs ?? 0))}`
        );
        break;
      case "verify.done":
        lines.push(
          `${shortTime(event.at)} verify ${field(event, "issueKey")}: ${event.testsOk === true ? "tests passed" : "tests failed"}, gate ${field(event, "gateStatus")}${field(event, "sonarAfter") === "clear" ? ", rule clear" : ""}`
        );
        break;
      case "issue.published":
        lines.push(
          `${shortTime(event.at)} issue ${field(event, "issueKey")} -> ${field(event, "outcome")} (gate ${field(event, "gateStatus")})`
        );
        break;
      case "issue.final":
        if (!published) lines.push(`${shortTime(event.at)} issue ${field(event, "issueKey")} final: ${field(event, "outcome")}`);
        break;
    }
  }
  return lines;
}

/**
 * A compact, work-only timeline: every tick that touched an issue, with idle heartbeats collapsed
 * into one count. The raw log keeps every heartbeat for anyone who wants the full record.
 */
export function timelineLines(config: Config, date: string, limit = 80): string[] {
  const events = readLog(config, date);
  if (events.length === 0) return [];
  const groups = new Map<string, LogEvent[]>();
  for (const event of events) {
    if (!event.tickAt) continue;
    const group = groups.get(event.tickAt);
    if (group) group.push(event);
    else groups.set(event.tickAt, [event]);
  }

  const lines: string[] = [];
  const seenTicks = new Set<string>();
  let idleTicks = 0;
  let firstStart = false;
  let firstPlan = false;

  for (const event of events) {
    if (event.kind === "shift.start") {
      const hours = event.hours ? ` for ${field(event, "hours")}h` : "";
      lines.push(`${shortTime(event.at)} shift started${hours}`);
      continue;
    }
    if (event.kind === "shift.stop") {
      lines.push(`${shortTime(event.at)} shift stopped (${field(event, "reason") || "done"})`);
      continue;
    }
    if (!event.tickAt) {
      if (event.kind === "night.start" && !firstStart) {
        firstStart = true;
        lines.push(nightStartLine(event));
      } else if (event.kind === "scout.plan" && !firstPlan) {
        firstPlan = true;
        lines.push(scoutLine(event));
      } else if (event.kind === "night.resume") {
        lines.push(resumeLine(event));
      } else {
        lines.push(...workLines([event]));
      }
      continue;
    }
    if (seenTicks.has(event.tickAt)) continue;
    seenTicks.add(event.tickAt);
    const group = groups.get(event.tickAt) ?? [];
    if (!group.some((entry) => entry.kind === "issue.start")) {
      if (group.some((entry) => entry.kind === "tick.idle")) idleTicks += 1;
      continue;
    }
    const start = group.find((entry) => entry.kind === "night.start");
    if (start && !firstStart) {
      firstStart = true;
      lines.push(nightStartLine(start));
    }
    const plan = group.find((entry) => entry.kind === "scout.plan");
    if (plan && !firstPlan) {
      firstPlan = true;
      lines.push(scoutLine(plan));
    }
    const resume = group.find((entry) => entry.kind === "night.resume");
    if (resume) lines.push(resumeLine(resume));
    lines.push(...workLines(group));
  }

  if (idleTicks > 0) {
    lines.push(`${idleTicks} idle heartbeat tick(s) with no issue due are recorded in runs/${date}.jsonl`);
  }
  return lines.slice(-limit);
}

export interface ResumeInfo {
  skippedFinished: number;
  /** True only when the previous process died without closing its night (a real crash resume). */
  restarted?: boolean;
}

export function renderReport(
  plan: NightPlan,
  results: IssueResult[],
  timeline: string[],
  resume?: ResumeInfo,
  now: Date = new Date(),
  draftPrUrls?: DraftPrUrls
): string {
  const fixed = results.filter((result) => result.outcome === "fixed");
  const needsAttention = results.filter((result) => result.outcome !== "fixed");
  const remaining = plan.issues.filter((issue) => issue.status !== "done" && issue.status !== "failed");
  const line = (text = ""): string => `${text}\n`;
  const reportDate = now.toISOString().slice(0, 10);

  let out = "";
  out += `# Night Shift Morning Report — ${reportDate} (UTC)\n\n`;
  if (reportDate !== plan.date) {
    out += `_The heading shows the real wall-clock date (UTC). This run used the logical night label \`${plan.date}\` passed with \`--date\`; every timestamp below is on ${reportDate} UTC._\n\n`;
  }
  out += `Good morning. While you were asleep the Night Shift crew worked through **${results.length} SonarQube issue${results.length === 1 ? "" : "s"}** in \`${plan.baseBranch}\`.\n\n`;
  if (resume && resume.skippedFinished > 0) {
    out += resume.restarted
      ? `- Resumed after an interrupted run: ${resume.skippedFinished} finished issue(s) were skipped, so no work was repeated.\n\n`
      : `- ${resume.skippedFinished} issue(s) had already finished earlier in this shift; later ticks skipped them, so no work was repeated.\n\n`;
  }
  out += `| Metric | Count |\n| --- | ---: |\n`;
  const scannedMetric =
    typeof plan.total === "number" && plan.total > plan.scanned
      ? `first ${plan.scanned} of ${plan.total}`
      : String(plan.scanned);
  out += `| Issues scanned | ${scannedMetric} |\n`;
  out += `| Picked for tonight | ${plan.issues.length} |\n`;
  if (resume && resume.skippedFinished > 0) {
    const label = resume.restarted ? "Finished before the restart, skipped" : "Finished earlier in this shift, skipped";
    out += `| ${label} | ${resume.skippedFinished} |\n`;
  }
  out += `| Fixed with a PR ready | ${fixed.length} |\n`;
  out += `| Needs your attention | ${needsAttention.length} |\n`;
  if (remaining.length > 0) out += `| Still queued | ${remaining.length} |\n`;
  out += "\n";

  if (fixed.length > 0) {
    out += `## Fixed and ready for review\n\n`;
    for (const result of fixed) {
      out += `- [x] \`${result.issueKey}\` — ${result.rule} in \`${result.file}\`\n`;
      out += `  - Tests: passed · SonarQube quality gate: **${result.gateStatus}**\n`;
      out += `  - Reviewer: ${result.review || "approved"}\n`;
      if (result.tirion && !result.tirion.ok) {
        const why = outcomeField(result.tirion.outcome, "failed");
        out += `  - Tirion exited ${result.tirion.exitCode} (${why}); the diff was still tested, gated and reviewed.\n`;
      }
      out += characterizationLine(result);
      out += `  - Pull request: ${result.prUrl ?? "(see branch)"}\n`;
      if (result.tirion?.finalText) out += `  - Tirion said: "${result.tirion.finalText.replace(/\s+/g, " ").slice(0, 180)}"\n`;
    }
    out += line();
  }

  if (needsAttention.length > 0) {
    out += `## Needs your attention\n\n`;
    for (const result of needsAttention) {
      const label = OUTCOME_LABEL[result.outcome] ?? result.outcome;
      const why = result.tirion ? outcomeField(result.tirion.outcome, "failed") : "failed";
      const prUrl = result.prUrl || draftPrUrlFor(draftPrUrls, result.issueKey);
      out += `- [ ] \`${result.issueKey}\` — ${result.rule} in \`${result.file}\`\n`;
      out += `  - **${label}** · gate ${result.gateStatus} · tests ${testStatus(result)}\n`;
      out += `  - ${(result.note || "No detail recorded.").replace(/\(\[object Object\]\)/g, `(${why})`)}\n`;
      out += characterizationLine(result);
      if (prUrl) out += `  - Draft pull request (not ready): ${prUrl}\n`;
      if (result.branch) out += `  - Branch left for you: \`${result.branch}\`\n`;
    }
    out += line();
  }

  if (remaining.length > 0) {
    out += `## Still queued\n\n`;
    for (const issue of remaining) {
      out += `- \`${issue.key}\` — ${issue.rule} in \`${issue.file}\` (status: ${issue.status})\n`;
    }
    out += line();
  }

  if (timeline.length > 0) {
    out += `## What happened, in order\n\n`;
    for (const entry of timeline) out += `- ${entry}\n`;
    out += line();
  }

  out += `## Honest notes\n\n`;
  out += `- SonarQube rule messages that mention secrets, credentials, injection or similar risky patterns are never handed to an autonomous fixer; they need a human.\n`;
  out += `- The Reviewer agent must approve the diff before commit. A pull request is marked ready (or opened in branch mode) only when tests pass, the SonarQube quality gate is green, and the fixed rule is no longer reported.\n`;
  out += `- For refactoring rules (complexity and nested ternaries), Tirion first adds characterization tests that pass on the unchanged code and commits them as a separate test commit, then writes the fix as the second commit.\n`;
  if (needsAttention.length > 0) {
    out += `- ${needsAttention.length} issue(s) did not clear verification tonight. Their branches and logs are above — nothing was merged or hidden.\n`;
  } else {
    out += `- Nothing failed to clear verification tonight.\n`;
  }
  out += `\n_Generated by the Night Shift crew on Omega, with fixes written by Tirion and checked by SonarQube._\n`;
  return out;
}

export interface ReportOutcome {
  path: string;
  text: string;
  fixed: number;
  needsAttention: number;
}

export async function writeReport(
  config: Config,
  logger: RunLogger,
  plan: NightPlan,
  results: IssueResult[],
  resume?: ResumeInfo,
  now: Date = new Date()
): Promise<ReportOutcome> {
  const draftPrUrls = new Map<string, string>();
  for (const event of readLog(config, plan.date)) {
    if (event.kind !== "pr.draft") continue;
    const issueKey = field(event, "issueKey");
    const prUrl = field(event, "prUrl");
    if (issueKey && prUrl) draftPrUrls.set(issueKey, prUrl);
  }
  const timeline = timelineLines(config, plan.date);
  const text = renderReport(plan, results, timeline, resume, now, draftPrUrls);
  const path = reportPath(config);
  writeFileSync(path, text);

  const fixed = results.filter((result) => result.outcome === "fixed").length;
  const needsAttention = results.length - fixed;
  logger.event("report.written", { path, fixed, needsAttention, issues: results.length });

  const summary = `Night Shift ${plan.date}: ${fixed} fixed with PRs, ${needsAttention} need attention. Full report: MORNING_REPORT.md`;
  if (!config.mock) {
    if (config.slackWebhook) {
      await fetch(config.slackWebhook, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: `*Morning report ready*\n${summary}` })
      }).catch((error) => logger.event("report.notify.failed", { channel: "slack", error: String(error) }));
    }
    if (config.discordWebhook) {
      await fetch(config.discordWebhook, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: `**Morning report ready**\n${summary}` })
      }).catch((error) => logger.event("report.notify.failed", { channel: "discord", error: String(error) }));
    }
  }
  return { path, text, fixed, needsAttention };
}
