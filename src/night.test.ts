import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunLogger } from "./logger.js";
import { planNight, previousRunInterrupted, ruleCap, runNight, selectIssues } from "./night.js";
import { planPath, readJson, writeJsonAtomic, type NightPlan } from "./state.js";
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

  it("records the Sonar total on the plan and scout.plan event", async () => {
    const root = tempDir();
    const config = mockConfig(root, { maxIssues: 2 });
    const logger = createRunLogger(config.runsDir, DATE);
    const plan = await planNight(config, logger, DATE);
    expect(plan).toMatchObject({ scanned: 3, total: 3 });
    expect(logEvents(root).find((event) => event.kind === "scout.plan")).toMatchObject({ scanned: 3, total: 3 });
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
      budget: 1,
      restarted: false
    });
    expect((resumeEvents[0]!.skippedFinishedKeys as string[]).length).toBe(1);

    const report = readFileSync(join(root, "MORNING_REPORT.md"), "utf8");
    expect(report).toContain("| Finished earlier in this shift, skipped | 1 |");
    expect(report).toContain(
      "1 issue(s) had already finished earlier in this shift; later ticks skipped them, so no work was repeated."
    );
    expect(report).toContain("tick skipped 1 finished issue(s), continuing with 2 pending");
    expect(report).not.toContain("RESUME skipped");
  });

  it("only calls it a resume when the previous process left its night unfinished", async () => {
    const root = tempDir();
    const config = mockConfig(root, { issuesPerRun: 1 });
    await runNight(config, DATE, T0);
    // A kill after night.start leaves that start without a matching night.finished.
    appendFileSync(
      join(root, "runs", `${DATE}.jsonl`),
      `${JSON.stringify({ at: new Date().toISOString(), kind: "night.start", date: DATE })}\n`
    );
    expect(previousRunInterrupted(config, DATE)).toBe(true);

    await runNight(config, DATE, new Date(T0.getTime() + 120_000));
    const resumeEvents = logEvents(root).filter((event) => event.kind === "night.resume");
    expect(resumeEvents).toHaveLength(1);
    expect(resumeEvents[0]).toMatchObject({ restarted: true, skippedFinished: 1 });
    const report = readFileSync(join(root, "MORNING_REPORT.md"), "utf8");
    expect(report).toContain("Resumed after an interrupted run: 1 finished issue(s) were skipped, so no work was repeated.");
    expect(report).toContain("RESUME skipped 1 finished issue(s), continuing with 2 pending");
  });
});

describe("plan backfill", () => {
  it("refills a failed slot and stops at maxAttempts", async () => {
    const root = tempDir();
    const config = mockConfig(root, { maxIssues: 2, maxAttempts: 3 });
    const logger = createRunLogger(config.runsDir, DATE);
    const seeded: NightPlan = {
      date: DATE,
      createdAt: "2026-12-19T00:00:00.000Z",
      baseBranch: "main",
      scanned: 3,
      issues: [
        { ...synthIssue("mock-issue-1", "typescript:S3776"), status: "failed", attempts: 1 },
        { ...synthIssue("mock-issue-2", "typescript:S3358"), status: "done", attempts: 1 }
      ]
    };
    writeJsonAtomic(planPath(config, DATE), seeded);

    const refreshed = await planNight(config, logger, DATE);
    expect(refreshed.issues.map((issue) => issue.key)).toEqual([
      "mock-issue-1",
      "mock-issue-2",
      "mock-issue-3"
    ]);
    expect(refreshed.issues[2]).toMatchObject({ status: "pending", attempts: 0 });

    // Both active slots are now full again: no further scan is needed.
    const settled = await planNight(config, logger, DATE);
    expect(settled.issues).toHaveLength(3);
    const refreshes = logEvents(root).filter((event) => event.kind === "scout.refresh");
    expect(refreshes[0]).toMatchObject({ added: 1, planned: 3, total: 3 });
    expect(refreshes[1]).toMatchObject({ added: 0, full: true });
  });

  it("will not backfill past maxAttempts even when slots are empty", async () => {
    const root = tempDir();
    const config = mockConfig(root, { maxIssues: 2, maxAttempts: 2 });
    const logger = createRunLogger(config.runsDir, DATE);
    const seeded: NightPlan = {
      date: DATE,
      createdAt: "2026-12-19T00:00:00.000Z",
      baseBranch: "main",
      scanned: 3,
      issues: [
        { ...synthIssue("mock-issue-1", "typescript:S3776"), status: "failed", attempts: 1 },
        { ...synthIssue("mock-issue-2", "typescript:S3358"), status: "failed", attempts: 1 }
      ]
    };
    writeJsonAtomic(planPath(config, DATE), seeded);
    const refreshed = await planNight(config, logger, DATE);
    expect(refreshed.issues).toHaveLength(2);
    expect(logEvents(root).find((event) => event.kind === "scout.refresh")).toMatchObject({
      added: 0,
      full: true,
      attemptsLeft: 0
    });
  });
});
