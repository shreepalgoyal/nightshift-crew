import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.js";
import type { RunLogger } from "./logger.js";
import { reportPath, type IssueResult, type NightPlan } from "./state.js";

const OUTCOME_LABEL: Record<string, string> = {
  fixed: "PR opened",
  "tirion-failed": "Tirion could not finish the fix",
  "no-change": "Tirion made no change",
  "path-refused": "Refused: protected path in diff",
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

function timelineLines(config: Config, date: string, limit = 14): string[] {
  const file = join(config.runsDir, `${date}.jsonl`);
  if (!existsSync(file)) return [];
  const wanted = new Set([
    "night.start",
    "night.resume",
    "scout.plan",
    "issue.start",
    "issue.resume",
    "tirion.fix.done",
    "verify.done",
    "issue.published",
    "issue.final"
  ]);
  const lines: string[] = [];
  for (const raw of readFileSync(file, "utf8").split("\n")) {
    if (!raw.trim()) continue;
    try {
      const event = JSON.parse(raw) as { at: string; kind: string; [key: string]: unknown };
      if (!wanted.has(event.kind)) continue;
      if (event.kind === "issue.published") {
        lines.push(`${shortTime(event.at)} issue ${String(event.issueKey)} -> ${String(event.outcome)} (gate ${String(event.gateStatus)})`);
      } else if (event.kind === "issue.resume") {
        lines.push(`${shortTime(event.at)} RESUME ${String(event.issueKey)} from superstep ${String(event.superstep)}`);
      } else if (event.kind === "night.resume") {
        lines.push(
          `${shortTime(event.at)} RESUME skipped ${String(event.skippedFinished)} finished issue(s), continuing with ${String(event.pending)} pending`
        );
      } else if (event.kind === "issue.start") {
        lines.push(`${shortTime(event.at)} issue ${String(event.issueKey)} started (${String(event.rule)})`);
      } else if (event.kind === "scout.plan") {
        lines.push(`${shortTime(event.at)} Scout selected ${String(event.selected)} of ${String(event.scanned)} issues`);
      } else if (event.kind === "tirion.fix.done") {
        lines.push(`${shortTime(event.at)} Tirion ${String(event.issueKey)} ok=${String(event.ok)} ${String(event.durationMs)}ms`);
      } else if (event.kind === "night.start") {
        lines.push(`${shortTime(event.at)} night shift started (model ${String(event.model)}${event.mock ? ", mock" : ""})`);
      } else if (event.kind === "issue.final") {
        lines.push(`${shortTime(event.at)} issue ${String(event.issueKey)} final: ${String(event.outcome)}`);
      }
    } catch {
      // ignore malformed line
    }
  }
  return lines.slice(-limit);
}

export interface ResumeInfo {
  skippedFinished: number;
}

export function renderReport(
  plan: NightPlan,
  results: IssueResult[],
  timeline: string[],
  resume?: ResumeInfo
): string {
  const fixed = results.filter((result) => result.outcome === "fixed");
  const needsAttention = results.filter((result) => result.outcome !== "fixed");
  const remaining = plan.issues.filter((issue) => issue.status !== "done" && issue.status !== "failed");
  const line = (text = ""): string => `${text}\n`;

  let out = "";
  out += `# Night Shift Morning Report — ${plan.date} (UTC)\n\n`;
  out += `Good morning. While you were asleep the Night Shift crew worked through **${results.length} SonarQube issue${results.length === 1 ? "" : "s"}** in \`${plan.baseBranch}\`.\n\n`;
  if (resume && resume.skippedFinished > 0) {
    out += `- Resumed from a previous run: ${resume.skippedFinished} finished issue(s) were skipped, so no work was repeated.\n\n`;
  }
  out += `| Metric | Count |\n| --- | ---: |\n`;
  out += `| Issues scanned | ${plan.scanned} |\n`;
  out += `| Picked for tonight | ${plan.issues.length} |\n`;
  if (resume && resume.skippedFinished > 0) {
    out += `| Finished earlier, skipped this run | ${resume.skippedFinished} |\n`;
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
      if (result.characterization?.files?.length) {
        out += `  - Characterization tests (first commit): ${result.characterization.files.map((file) => `\`${file}\``).join(", ")}\n`;
      }
      out += `  - Pull request: ${result.prUrl ?? "(see branch)"}\n`;
      if (result.tirion?.finalText) out += `  - Tirion said: "${result.tirion.finalText.replace(/\s+/g, " ").slice(0, 180)}"\n`;
    }
    out += line();
  }

  if (needsAttention.length > 0) {
    out += `## Needs your attention\n\n`;
    for (const result of needsAttention) {
      const label = OUTCOME_LABEL[result.outcome] ?? result.outcome;
      out += `- [ ] \`${result.issueKey}\` — ${result.rule} in \`${result.file}\`\n`;
      out += `  - **${label}** · gate ${result.gateStatus} · tests ${result.testsOk ? "passed" : "failed"}\n`;
      out += `  - ${result.note || "No detail recorded."}\n`;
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
  resume?: ResumeInfo
): Promise<ReportOutcome> {
  const timeline = timelineLines(config, plan.date);
  const text = renderReport(plan, results, timeline, resume);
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
