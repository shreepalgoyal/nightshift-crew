import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ruleCap, runNight, selectIssues } from "./night.js";
import { planPath, readJson, type NightPlan } from "./state.js";
import { mockConfig, tempDir } from "./test-utils.js";
import type { NightIssue } from "./tools/sonar.js";

const DATE = "2026-12-19";
const T0 = new Date("2026-12-19T01:00:00.000Z");

function logEvents(root: string, day = DATE): Array<{ kind: string; [key: string]: unknown }> {
  const file = join(root, "runs", `${day}.jsonl`);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { kind: string });
}

function synthIssue(key: string, rule: string): NightIssue {
  return {
    key,
    rule,
    message: "m",
    file: `${key}.js`,
    line: 1,
    severity: "MINOR",
    type: "CODE_SMELL"
  };
}

describe("Scout ranking", () => {
  it("prefers S3776 and S3358, caps each rule at about a third, and puts S7726 renames last", () => {
    const issues: NightIssue[] = [];
    for (let i = 0; i < 16; i += 1) issues.push(synthIssue(`c${i}`, "javascript:S3776"));
    for (let i = 0; i < 13; i += 1) issues.push(synthIssue(`t${i}`, "javascript:S3358"));
    for (let i = 0; i < 7; i += 1) issues.push(synthIssue(`o${i}`, "javascript:S6582"));
    for (let i = 0; i < 154; i += 1) issues.push(synthIssue(`r${i}`, "javascript:S7726"));

    const selected = selectIssues(issues, 12);
    expect(selected).toHaveLength(12);
    expect(ruleCap(12)).toBe(4);
    const counts: Record<string, number> = {};
    for (const issue of selected) {
      const id = issue.rule.split(":").pop()!;
      counts[id] = (counts[id] ?? 0) + 1;
    }
    expect(counts.S3776).toBe(4);
    expect(counts.S3358).toBe(4);
    expect(counts.S6582).toBe(4);
    expect(counts.S7726).toBeUndefined();
    expect(selected.every((issue) => !issue.rule.endsWith(":S7726"))).toBe(true);
  });

  it("stays within the cap even when one rule dominates a small night", () => {
    const issues = [
      ...Array.from({ length: 10 }, (_, i) => synthIssue(`r${i}`, "javascript:S7726")),
      ...Array.from({ length: 5 }, (_, i) => synthIssue(`c${i}`, "javascript:S3776")),
      ...Array.from({ length: 2 }, (_, i) => synthIssue(`x${i}`, "javascript:S6582"))
    ];
    const selected = selectIssues(issues, 6);
    expect(selected).toHaveLength(6);
    expect(selected.filter((issue) => issue.rule.endsWith(":S3776"))).toHaveLength(2);
    expect(selected.filter((issue) => issue.rule.endsWith(":S6582"))).toHaveLength(2);
    expect(selected.filter((issue) => issue.rule.endsWith(":S7726"))).toHaveLength(2);
  });
});

describe("runNight pacing", () => {
  it("processes only issuesPerRun issues and leaves the rest pending for the next tick", async () => {
    const root = tempDir();
    const config = mockConfig(root, { issuesPerRun: 1 });

    const first = await runNight(config, DATE, T0);
    expect(first.results).toHaveLength(1);
    const afterFirst = readJson<NightPlan>(planPath(config, DATE))!;
    expect(afterFirst.issues.filter((issue) => issue.status === "pending")).toHaveLength(2);
    expect(afterFirst.issues.filter((issue) => issue.status === "done" || issue.status === "failed")).toHaveLength(1);

    const second = await runNight(config, DATE, new Date(T0.getTime() + 60_000));
    expect(second.results).toHaveLength(2);
    const afterSecond = readJson<NightPlan>(planPath(config, DATE))!;
    expect(afterSecond.issues.filter((issue) => issue.status === "pending")).toHaveLength(1);
    expect(afterSecond.issues.filter((issue) => issue.status === "done" || issue.status === "failed")).toHaveLength(2);

    const starts = logEvents(root).filter((event) => event.kind === "issue.start");
    expect(starts).toHaveLength(2);
    expect(new Set(starts.map((event) => event.issueKey)).size).toBe(2);
  });

  it("keeps existing behavior when issuesPerRun is 0 and emits no resume event on the first run", async () => {
    const root = tempDir();
    const config = mockConfig(root, { issuesPerRun: 0 });

    const outcome = await runNight(config, DATE, T0);
    expect(outcome.results).toHaveLength(3);
    const plan = readJson<NightPlan>(planPath(config, DATE))!;
    expect(plan.issues.every((issue) => issue.status === "done" || issue.status === "failed")).toBe(true);

    const events = logEvents(root);
    expect(events.some((event) => event.kind === "night.resume")).toBe(false);

    const report = readFileSync(join(root, "MORNING_REPORT.md"), "utf8");
    expect(report).not.toContain("Finished earlier, skipped this run");
    expect(report).not.toContain("Resumed from a previous run");
  });
});

describe("runNight resume", () => {
  it("logs night.resume and reports skipped finished issues on a second run for the same date", async () => {
    const root = tempDir();
    const config = mockConfig(root, { issuesPerRun: 1 });

    await runNight(config, DATE, T0);
    const second = await runNight(config, DATE, new Date(T0.getTime() + 60_000));
    expect(second.results).toHaveLength(2);

    const resumeEvents = logEvents(root).filter((event) => event.kind === "night.resume");
    expect(resumeEvents).toHaveLength(1);
    expect(resumeEvents[0]).toMatchObject({
      date: DATE,
      skippedFinished: 1,
      pending: 2,
      budget: 1
    });
    expect((resumeEvents[0]!.skippedFinishedKeys as string[]).length).toBe(1);

    const report = readFileSync(join(root, "MORNING_REPORT.md"), "utf8");
    expect(report).toContain("| Finished earlier, skipped this run | 1 |");
    expect(report).toContain(
      "Resumed from a previous run: 1 finished issue(s) were skipped, so no work was repeated."
    );
    expect(report).toContain("RESUME skipped 1 finished issue(s), continuing with 2 pending");
  });
});
