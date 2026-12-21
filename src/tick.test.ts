import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { mockConfig, tempDir } from "./test-utils.js";
import { lockPath, planPath, readJson, type IssueResult, type NightPlan } from "./state.js";
import { defaultSchedule, nextDueAt, readSchedule, schedulePath, tick, type NightSchedule } from "./tick.js";

const DATE = "2026-12-19";
// A far-future clock keeps assertions deterministic no matter when the suite runs.
const T0 = new Date("2030-01-01T00:00:00.000Z");

function logEvents(root: string, day = DATE): Array<{ kind: string; [key: string]: unknown }> {
  const file = join(root, "runs", `${day}.jsonl`);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { kind: string });
}

describe("schedule helpers", () => {
  const config = mockConfig("/tmp/nightshift-tick", { intervalMs: 60_000 });

  it("defaults to a 15 minute interval and reads a stored schedule", () => {
    const fallback = defaultSchedule();
    expect(fallback).toMatchObject({ scheduleId: "nightshift-nightly", taskId: "fix-sonar-issues", intervalMs: 900_000, activeDate: null });
    expect(readSchedule(mockConfig(tempDir()))).toMatchObject({ intervalMs: 900_000, lastRunAt: null });

    const root = tempDir();
    const cfg = mockConfig(root, { intervalMs: 60_000 });
    writeFileSync(schedulePath(cfg), JSON.stringify({ lastRunAt: "2030-01-01T00:00:00.000Z", intervalMs: -5, cadence: "daily" }));
    const loaded = readSchedule(cfg);
    expect(loaded.intervalMs).toBe(60_000);
    expect(loaded.cadence).toBe("interval");
    expect(loaded.lastRunAt).toBe("2030-01-01T00:00:00.000Z");
  });

  it("computes the next due time", () => {
    const schedule = defaultSchedule(config);
    expect(nextDueAt(schedule, T0)).toBeNull();
    expect(nextDueAt({ ...schedule, lastRunAt: "not-a-date" }, T0)).toBeNull();
    expect(nextDueAt({ ...schedule, activeDate: DATE, lastRunAt: T0.toISOString() }, T0)).toBeNull();
    const last = T0.toISOString();
    expect(nextDueAt({ ...schedule, lastRunAt: last }, T0)?.toISOString()).toBe("2030-01-01T00:01:00.000Z");
    expect(nextDueAt({ ...schedule, lastRunAt: last }, new Date(T0.getTime() + 61_000))).toBeNull();
  });
});

describe("tick", () => {
  it("runs a due night, records the schedule and report, then idles until the interval passes", async () => {
    const root = tempDir();
    const config = mockConfig(root, { intervalMs: 60_000 });

    const first = await tick(config, DATE, T0);
    expect(first.status).toBe("ran");
    expect(first.date).toBe(DATE);
    expect(first.message).toBe("3 processed, 2 fixed with PRs, 1 need attention");
    expect(first.outcome?.results).toHaveLength(3);

    const schedule = readJson<NightSchedule>(schedulePath(config))!;
    expect(schedule.activeDate).toBeNull();
    expect(schedule.lastDate).toBe(DATE);
    expect(schedule.intervalMs).toBe(60_000);
    expect(Date.parse(schedule.lastRunAt!)).toBeGreaterThanOrEqual(T0.getTime());
    expect(existsSync(join(root, "MORNING_REPORT.md"))).toBe(true);

    const finished = new Date(schedule.lastRunAt!);
    const idle = await tick(config, DATE, new Date(finished.getTime() + 10_000));
    expect(idle.status).toBe("idle");
    expect(idle.nextRunAt).toBe(new Date(finished.getTime() + 60_000).toISOString());
    expect(idle.message).toContain("not due");

    const events = logEvents(root);
    const kinds = events.map((event) => event.kind);
    expect(kinds).toEqual(expect.arrayContaining(["tick.due", "night.start", "tick.done", "tick.idle"]));
    expect(events.every((event) => typeof event.tickAt === "string")).toBe(true);
    expect(events.find((event) => event.kind === "tick.due")?.tickAt).toBe(T0.toISOString());
  });

  it("advances the schedule using the caller's clock", async () => {
    const root = tempDir();
    const config = mockConfig(root, { intervalMs: 60_000 });
    const finishedMs = T0.getTime() + 5_000;
    const result = await tick(config, DATE, T0, () => finishedMs);
    expect(result.status).toBe("ran");
    const schedule = readJson<NightSchedule>(schedulePath(config))!;
    expect(schedule.lastRunAt).toBe(new Date(finishedMs).toISOString());
  });

  it("labels the log with the logical night date and excludes configured issue keys", async () => {
    const root = tempDir();
    const config = mockConfig(root, { intervalMs: 60_000, excludeIssueKeys: ["mock-issue-1"] });
    const freshDate = "2026-12-21";
    const run = await tick(config, freshDate, new Date("2026-12-20T19:00:00.000Z"));
    expect(run.status).toBe("ran");
    expect(existsSync(join(root, "runs", "2026-12-21.jsonl"))).toBe(true);
    expect(existsSync(join(root, "runs", "2026-12-20.jsonl"))).toBe(false);
    expect(run.outcome?.plan.issues.map((issue) => issue.key)).not.toContain("mock-issue-1");
    expect(run.outcome?.plan.issues).toHaveLength(2);
  });

  it("re-scans on later ticks without redoing finished issues", async () => {
    const root = tempDir();
    const config = mockConfig(root, { intervalMs: 60_000 });

    const first = await tick(config, DATE, T0);
    const startsAfterFirst = logEvents(root).filter((event) => event.kind === "issue.start").length;
    expect(startsAfterFirst).toBe(3);

    const next = await tick(config, DATE, new Date(T0.getTime() + 120_000));
    expect(next.status).toBe("ran");
    expect(next.outcome?.results).toHaveLength(3);
    expect(next.outcome?.report.fixed).toBe(2);

    const events = logEvents(root);
    expect(events.filter((event) => event.kind === "issue.start")).toHaveLength(3);
    const refreshes = events.filter((event) => event.kind === "scout.refresh");
    expect(refreshes).toHaveLength(1);
    expect(refreshes[0]).toMatchObject({ scanned: 3, added: 0 });
    const plan = readJson<NightPlan>(planPath(config, DATE))!;
    expect(plan.issues.map((issue) => issue.status)).toEqual(["done", "done", "failed"]);
    expect(first.outcome?.report.fixed).toBe(2);
  });

  it("stops re-scanning once the nightly attempt cap is reached", async () => {
    const root = tempDir();
    const config = mockConfig(root, { intervalMs: 60_000, maxIssues: 1, maxAttempts: 1 });
    await tick(config, DATE, T0);
    const second = await tick(config, DATE, new Date(T0.getTime() + 120_000));
    expect(second.status).toBe("ran");
    expect(second.outcome?.results).toHaveLength(1);
    const refresh = logEvents(root).find((event) => event.kind === "scout.refresh");
    expect(refresh).toMatchObject({ added: 0, full: true });
  });

  it("backfills a failed slot from the scout list until the attempt cap", async () => {
    const root = tempDir();
    const config = mockConfig(root, { intervalMs: 60_000, maxIssues: 1, maxAttempts: 2 });
    await tick(config, DATE, T0);
    const second = await tick(config, DATE, new Date(T0.getTime() + 120_000));
    expect(second.status).toBe("ran");
    expect(second.outcome?.results).toHaveLength(2);
    const refresh = logEvents(root).find((event) => event.kind === "scout.refresh");
    expect(refresh).toMatchObject({ added: 1, issues: ["mock-issue-2"], planned: 2, attemptsLeft: 0 });
  });

  it("records an error when another live process holds the lock, then resumes when it is released", async () => {
    const root = tempDir();
    const config = mockConfig(root, { intervalMs: 60_000, lockStaleMs: 600_000 });
    const lock = lockPath(config);
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));

    const blocked = await tick(config, DATE, T0);
    expect(blocked.status).toBe("error");
    expect(blocked.error).toMatch(/lock held/);
    const afterError = readJson<NightSchedule>(schedulePath(config))!;
    expect(afterError.activeDate).toBe(DATE);
    expect(afterError.lastRunAt).toBeNull();

    // While the same process is still alive the lock is honoured; remove it to simulate recovery.
    writeFileSync(lock, JSON.stringify({ pid: 999_999_999, at: new Date().toISOString() }));
    const recovered = await tick(config, DATE, new Date(T0.getTime() + 1_000));
    expect(recovered.status).toBe("ran");
    const resumed = readJson<NightSchedule>(schedulePath(config))!;
    expect(resumed.activeDate).toBeNull();
    expect(resumed.lastRunAt).not.toBeNull();

    const events = logEvents(root);
    expect(events.some((event) => event.kind === "tick.error")).toBe(true);
    const due = events.filter((event) => event.kind === "tick.due");
    expect(due[1]).toMatchObject({ resumed: true });
  });

  it("treats a corrupt schedule as due and keeps previously stored results", async () => {
    const root = tempDir();
    const config = mockConfig(root, { intervalMs: 60_000 });
    writeFileSync(schedulePath(config), JSON.stringify({ lastRunAt: "garbage", intervalMs: 0 }));
    const result = await tick(config, DATE, T0);
    expect(result.status).toBe("ran");
    const results = result.outcome?.results as IssueResult[];
    expect(results).toHaveLength(3);
  });
});
