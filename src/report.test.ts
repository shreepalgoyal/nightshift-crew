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

const REPORT_NOW = new Date("2026-12-19T01:00:00.000Z");

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("renderReport", () => {
  it("reports fixed issues, failures, queued work and the timeline honestly", () => {
    const text = renderReport(plan, [fixed, rejected], ["01:00:00 issue i1 started (typescript:S1)"], undefined, REPORT_NOW);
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

  it("uses the wall-clock report date and explains a different logical night label", () => {
    const text = renderReport(plan, [fixed], [], undefined, new Date("2026-12-20T06:00:00.000Z"));
    expect(text).toContain("# Night Shift Morning Report — 2026-12-20 (UTC)");
    expect(text).toContain("logical night label `2026-12-19`");
    expect(text).not.toContain("# Night Shift Morning Report — 2026-12-19");
  });

  it("does not add a logical-label note when the dates match", () => {
    const text = renderReport(plan, [fixed], [], undefined, REPORT_NOW);
    expect(text).toContain("# Night Shift Morning Report — 2026-12-19 (UTC)");
    expect(text).not.toContain("logical night label");
  });

  it("does not call a normal tick skip a resume", () => {
    const text = renderReport(plan, [fixed], [], { skippedFinished: 2 }, REPORT_NOW);
    expect(text).toContain("| Finished earlier in this shift, skipped | 2 |");
    expect(text).toContain(
      "2 issue(s) had already finished earlier in this shift; later ticks skipped them, so no work was repeated."
    );
    expect(text).not.toContain("Resumed");
    expect(text.indexOf("| Picked for tonight |")).toBeLessThan(
      text.indexOf("| Finished earlier in this shift, skipped |")
    );
  });

  it("uses resume wording only after an interrupted run", () => {
    const text = renderReport(plan, [fixed], [], { skippedFinished: 2, restarted: true }, REPORT_NOW);
    expect(text).toContain("| Finished before the restart, skipped | 2 |");
    expect(text).toContain(
      "Resumed after an interrupted run: 2 finished issue(s) were skipped, so no work was repeated."
    );
  });

  it("notes when a fixed PR came from a diff Tirion wrote before exiting non-zero", () => {
    const salvaged: IssueResult = {
      ...fixed,
      tirion: { ...fixed.tirion!, ok: false, exitCode: 1, outcome: "cancelled" }
    };
    const text = renderReport(plan, [salvaged], [], undefined, REPORT_NOW);
    expect(text).toContain("Tirion exited 1 (cancelled); the diff was still tested, gated and reviewed.");
  });

  it("renders a historical object outcome readably instead of [object Object]", () => {
    const legacy: IssueResult = {
      ...rejected,
      outcome: "tirion-failed",
      note: "Tirion exited 1 ([object Object]). Branch left for review.",
      tirion: {
        ok: false,
        exitCode: 1,
        outcome: { status: "failed" } as unknown as string,
        sessionId: "",
        durationMs: 0,
        finalText: ""
      }
    };
    const text = renderReport(plan, [legacy], [], undefined, REPORT_NOW);
    expect(text).toContain("Tirion exited 1 (failed). Branch left for review.");
    expect(text).not.toContain("[object Object]");
  });

  it("distinguishes skipped verification from tests that actually failed", () => {
    const skippedHistorical: IssueResult = {
      ...rejected,
      issueKey: "sea",
      outcome: "tirion-failed",
      testsOk: false,
      gateStatus: "NOT_RUN",
      prUrl: null,
      note: "No approved fix commit to verify.",
      tirion: { ...rejected.tirion!, ok: false }
    };
    const historicalText = renderReport(plan, [skippedHistorical], [], undefined, REPORT_NOW);
    expect(historicalText).toContain("tests not run");
    expect(historicalText).not.toContain("tests failed");

    const skippedExplicit: IssueResult = {
      ...skippedHistorical,
      issueKey: "seq",
      testsRan: false,
      tirion: { ...rejected.tirion!, ok: true }
    };
    const explicitText = renderReport(plan, [skippedExplicit], [], undefined, REPORT_NOW);
    expect(explicitText).toContain("tests not run");

    const failed: IssueResult = {
      ...rejected,
      issueKey: "fail",
      outcome: "tests-failed",
      testsRan: true,
      testsOk: false,
      gateStatus: "NOT_RUN",
      note: "Tests failed on nightshift/fail."
    };
    const failedText = renderReport(plan, [failed], [], undefined, REPORT_NOW);
    expect(failedText).toContain("tests failed");
    expect(failedText).not.toContain("tests not run");
  });

  it("shows draft PR links from saved results and from pr.draft log events", async () => {
    const withDraft: IssueResult = { ...rejected, prUrl: "https://github.com/o/r/pull/5" };
    const direct = renderReport(plan, [withDraft], [], undefined, REPORT_NOW);
    expect(direct).toContain("Draft pull request (not ready): https://github.com/o/r/pull/5");

    const dir = tempDir();
    const config = mockConfig(dir);
    const logger = createRunLogger(config.runsDir, new Date("2026-12-19T01:00:00Z"));
    logger.event("pr.draft", {
      issueKey: "i2",
      branch: "nightshift/i2",
      prUrl: "https://github.com/o/r/pull/10",
      number: 10,
      existing: false
    });
    const outcome = await writeReport(config, logger, plan, [rejected], undefined, REPORT_NOW);
    expect(outcome.text).toContain("Draft pull request (not ready): https://github.com/o/r/pull/10");
  });

  it("shows first N of M when the scan hit the page cap", () => {
    const capped: NightPlan = { ...plan, scanned: 100, total: 212 };
    expect(renderReport(capped, [fixed], [], undefined, REPORT_NOW)).toContain("| Issues scanned | first 100 of 212 |");
    const complete: NightPlan = { ...plan, scanned: 5, total: 5 };
    expect(renderReport(complete, [fixed], [], undefined, REPORT_NOW)).toContain("| Issues scanned | 5 |");
  });

  it("shows characterization files or notes for needs-attention and fixed results", () => {
    const withFiles: IssueResult = {
      ...rejected,
      issueKey: "char-files",
      characterization: { files: ["test/char.test.ts"], note: "ignored when files exist" }
    };
    const filesText = renderReport(plan, [withFiles], [], undefined, REPORT_NOW);
    expect(filesText).toContain("Characterization tests (first commit): `test/char.test.ts`");

    const withNote: IssueResult = {
      ...rejected,
      issueKey: "char-note",
      characterization: { files: [], note: "Rule S107 does not need characterization tests." }
    };
    const noteText = renderReport(plan, [withNote], [], undefined, REPORT_NOW);
    expect(noteText).toContain("Characterization: Rule S107 does not need characterization tests.");

    const fixedWithNote: IssueResult = {
      ...fixed,
      issueKey: "char-fixed-note",
      characterization: { files: [], note: "Rule S107 does not need characterization tests." }
    };
    expect(renderReport(plan, [fixedWithNote], [], undefined, REPORT_NOW)).toContain(
      "Characterization: Rule S107 does not need characterization tests."
    );
  });

  it("says nothing failed when everything is green", () => {
    const done: NightPlan = { ...plan, issues: [plan.issues[0]!] };
    const text = renderReport(done, [fixed], [], undefined, REPORT_NOW);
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

    const outcome = await writeReport(config, logger, plan, [fixed, rejected], undefined, REPORT_NOW);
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

  it("recovers draft PR links from pr.draft events and includes scan totals", async () => {
    const dir = tempDir();
    const config = mockConfig(dir);
    const logger = createRunLogger(config.runsDir, new Date("2026-12-19T01:00:00Z"));
    logger.event("scout.plan", { selected: 2, scanned: 100, total: 212, issues: [] });
    logger.event("pr.draft", {
      issueKey: "i2",
      branch: "nightshift/i2",
      prUrl: "https://github.com/o/r/pull/10",
      number: 10,
      existing: false
    });
    const outcome = await writeReport(
      config,
      logger,
      { ...plan, scanned: 100, total: 212 },
      [fixed, rejected],
      undefined,
      REPORT_NOW
    );
    expect(outcome.text).toContain("| Issues scanned | first 100 of 212 |");
    expect(outcome.text).toContain("Scout selected 2 of 100 issues (212 total)");
    expect(outcome.text).toContain("Draft pull request (not ready): https://github.com/o/r/pull/10");
  });

  it("lists only work ticks and collapses idle heartbeats into a count", async () => {
    const dir = tempDir();
    const config = mockConfig(dir);
    const day = createRunLogger(config.runsDir, "2026-12-19");
    day.event("shift.start", { hours: 6.5 });
    const t1 = day.child({ tickAt: "2026-12-19T01:00:00.000Z" });
    t1.event("tick.due", {});
    t1.event("night.start", { model: "echo", mock: true });
    t1.event("scout.plan", { selected: 1, scanned: 5 });
    t1.event("night.resume", { skippedFinished: 1, pending: 1 });
    t1.event("issue.start", { issueKey: "i1", rule: "typescript:S1" });
    t1.event("characterization.commit", { issueKey: "i1", files: ["test/a.test.ts"] });
    t1.event("tirion.fix.done", { issueKey: "i1", ok: true, durationMs: 95_000 });
    t1.event("verify.done", { issueKey: "i1", testsOk: true, gateStatus: "OK", sonarAfter: "clear" });
    t1.event("issue.published", { issueKey: "i1", outcome: "fixed", gateStatus: "OK" });
    t1.event("issue.final", { issueKey: "i1", outcome: "fixed" });
    t1.event("night.finished", {});
    for (let i = 0; i < 3; i += 1) {
      day.child({ tickAt: `2026-12-19T02:0${i}:00.000Z` }).event("tick.idle", {});
    }
    day.event("shift.stop", { reason: "duration" });

    const outcome = await writeReport(config, day, plan, [fixed], undefined, REPORT_NOW);
    expect(outcome.text).toContain("shift started for 6.5h");
    expect(outcome.text).toContain("issue i1 started (typescript:S1)");
    expect(outcome.text).toContain("characterization tests committed: `test/a.test.ts`");
    expect(outcome.text).toContain("Tirion i1 ok=true 1.6m");
    expect(outcome.text).toContain("verify i1: tests passed, gate OK, rule clear");
    expect(outcome.text).toContain("issue i1 -> fixed (gate OK)");
    expect(outcome.text).not.toContain("final: fixed");
    expect(outcome.text).toContain("3 idle heartbeat tick(s)");
    expect(outcome.text).not.toContain("tick.idle");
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
    await writeReport(config, logger, plan, [fixed], undefined, REPORT_NOW);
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
    await writeReport(config, logger, plan, [fixed], undefined, REPORT_NOW);
    const log = readFileSync(logger.path, "utf8");
    expect(log).toContain("report.notify.failed");
    expect(log).toContain("network down");
  });
});
