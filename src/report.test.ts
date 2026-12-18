import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRunLogger } from "./logger.js";
import { renderReport, writeReport } from "./report.js";
import type { IssueResult, NightPlan } from "./state.js";
import { mockConfig, tempDir } from "./test-utils.js";

const plan: NightPlan = {
  date: "2026-12-19",
  createdAt: "2026-12-19T00:00:00.000Z",
  baseBranch: "main",
  scanned: 5,
  issues: [
    { key: "i1", rule: "typescript:S1", message: "m1", file: "src/a.ts", line: 1, severity: "MAJOR", type: "CODE_SMELL", status: "done", attempts: 1 },
    { key: "i2", rule: "typescript:S2", message: "m2", file: "src/b.ts", line: 2, severity: "MINOR", type: "CODE_SMELL", status: "failed", attempts: 1 },
    { key: "i3", rule: "typescript:S3", message: "m3", file: "src/c.ts", line: 0, severity: "MINOR", type: "CODE_SMELL", status: "pending", attempts: 0 }
  ]
};

const fixed: IssueResult = {
  issueKey: "i1",
  rule: "typescript:S1",
  message: "m1",
  file: "src/a.ts",
  outcome: "fixed",
  branch: "nightshift/i1",
  changedFiles: ["src/a.ts"],
  testsOk: true,
  gateStatus: "OK",
  prUrl: "https://github.com/o/r/pull/1",
  review: "APPROVE: small and relevant",
  note: "Opened PR",
  tirion: { ok: true, exitCode: 0, outcome: "completed", sessionId: "s1", durationMs: 1200, finalText: "Removed the unused variable.\nTests pass." },
  at: "2026-12-19T01:00:00.000Z"
};

const rejected: IssueResult = {
  issueKey: "i2",
  rule: "typescript:S2",
  message: "m2",
  file: "src/b.ts",
  outcome: "review-rejected",
  branch: "nightshift/i2",
  changedFiles: ["src/b.ts"],
  testsOk: true,
  gateStatus: "OK",
  prUrl: null,
  review: "REJECT: changes unrelated behaviour",
  note: "Reviewer did not approve the diff",
  tirion: { ok: true, exitCode: 0, outcome: "completed", sessionId: "s2", durationMs: 900, finalText: "" },
  at: "2026-12-19T01:05:00.000Z"
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("renderReport", () => {
  it("reports fixed issues, failures, queued work and the timeline honestly", () => {
    const text = renderReport(plan, [fixed, rejected], ["01:00:00 issue i1 started (typescript:S1)"]);
    expect(text).toContain("# Night Shift Morning Report — 2026-12-19 (UTC)");
    expect(text).toContain("| Issues scanned | 5 |");
    expect(text).toContain("| Fixed with a PR ready | 1 |");
    expect(text).toContain("| Needs your attention | 1 |");
    expect(text).toContain("| Still queued | 1 |");
    expect(text).toContain("`i1`");
    expect(text).toContain("https://github.com/o/r/pull/1");
    expect(text).toContain('Tirion said: "Removed the unused variable. Tests pass."');
    expect(text).toContain("**Reviewer rejected the diff**");
    expect(text).toContain("Branch left for you: `nightshift/i2`");
    expect(text).toContain("`i3`");
    expect(text).toContain("## What happened, in order");
    expect(text).toContain("did not clear verification tonight");
  });

  it("reports resumed work when finished issues were skipped", () => {
    const text = renderReport(plan, [fixed], [], { skippedFinished: 2 });
    expect(text).toContain("| Finished earlier, skipped this run | 2 |");
    expect(text).toContain(
      "Resumed from a previous run: 2 finished issue(s) were skipped, so no work was repeated."
    );
    expect(text.indexOf("| Picked for tonight |")).toBeLessThan(
      text.indexOf("| Finished earlier, skipped this run |")
    );
  });

  it("says nothing failed when everything is green", () => {
    const done: NightPlan = { ...plan, issues: [plan.issues[0]!] };
    const text = renderReport(done, [fixed], []);
    expect(text).toContain("Nothing failed to clear verification tonight.");
    expect(text).not.toContain("Still queued");
    expect(text).not.toContain("What happened");
  });
});

describe("writeReport", () => {
  it("writes MORNING_REPORT.md and builds the timeline from the run log", async () => {
    const dir = tempDir();
    const config = mockConfig(dir);
    const logger = createRunLogger(config.runsDir, new Date("2026-12-19T01:00:00Z"));
    logger.event("night.start", { model: "echo", mock: true });
    logger.event("scout.plan", { selected: 3, scanned: 5, issues: [] });
    logger.event("issue.start", { issueKey: "i1", rule: "typescript:S1" });
    logger.event("tirion.fix.done", { issueKey: "i1", ok: true, durationMs: 42 });
    logger.event("issue.resume", { issueKey: "i2", superstep: 5 });
    logger.event("issue.published", { issueKey: "i1", outcome: "fixed", gateStatus: "OK" });
    logger.event("issue.final", { issueKey: "i1", outcome: "fixed" });
    logger.event("ignored.event", {});
    logger.event("tick.idle", { nextRunAt: "x" });

    const outcome = await writeReport(config, logger, plan, [fixed, rejected]);
    expect(outcome.path).toBe(join(dir, "MORNING_REPORT.md"));
    expect(existsSync(outcome.path)).toBe(true);
    expect(outcome.fixed).toBe(1);
    expect(outcome.needsAttention).toBe(1);
    const text = readFileSync(outcome.path, "utf8");
    expect(text).toContain("night shift started (model echo, mock)");
    expect(text).toContain("Scout selected 3 of 5 issues");
    expect(text).toContain("RESUME i2 from superstep 5");
    expect(text).toContain("Tirion i1 ok=true 42ms");
    expect(text).toContain("issue i1 -> fixed (gate OK)");
    expect(text).toContain("issue i1 final: fixed");
    expect(text).not.toContain("tick.idle");
  });

  it("sends Slack and Discord notifications in live mode", async () => {
    const dir = tempDir();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);
    const config = mockConfig(dir, {
      mock: false,
      slackWebhook: "https://hooks.slack.test/x",
      discordWebhook: "https://discord.test/y"
    });
    const logger = createRunLogger(config.runsDir);
    await writeReport(config, logger, plan, [fixed]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [slackUrl, slackInit] = fetchMock.mock.calls[0]!;
    expect(slackUrl).toBe("https://hooks.slack.test/x");
    expect(JSON.parse((slackInit as RequestInit).body as string).text).toContain("1 fixed with PRs, 0 need attention");
    expect(fetchMock.mock.calls[1]![0]).toBe("https://discord.test/y");
  });

  it("logs notification failures without throwing", async () => {
    const dir = tempDir();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));
    const config = mockConfig(dir, { mock: false, slackWebhook: "https://hooks.slack.test/x", discordWebhook: "https://discord.test/y" });
    const logger = createRunLogger(config.runsDir);
    await writeReport(config, logger, plan, [fixed]);
    const log = readFileSync(logger.path, "utf8");
    expect(log).toContain("report.notify.failed");
    expect(log).toContain("network down");
  });
});
