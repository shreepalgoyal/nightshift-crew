import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "./cli.js";
import {
  assertSafeDashboardHtml,
  buildDashboardModel,
  loadDashboardData,
  parseVerdict,
  redactText,
  renderDashboardHtml,
  shortRule,
  writeDashboard
} from "./dashboard.js";
import type { IssueResult, NightPlan } from "./state.js";
import { tempDir } from "./test-utils.js";

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function writeJsonl(path: string, events: Array<Record<string, unknown>>): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, events.map((event) => JSON.stringify(event)).join("\n") + "\n");
}

function makeResult(overrides: Partial<IssueResult> & Pick<IssueResult, "issueKey" | "outcome">): IssueResult {
  return {
    rule: "javascript:S3776",
    message: "Refactor this function to reduce its Cognitive Complexity.",
    file: "src/example.js",
    branch: `nightshift/${overrides.issueKey.toLowerCase()}`,
    changedFiles: ["src/example.js", "test/example.test.js"],
    testsOk: overrides.outcome === "fixed" || overrides.outcome === "review-rejected" || overrides.outcome === "uncharacterized",
    testsRan: overrides.outcome !== "tirion-failed",
    gateStatus: overrides.outcome === "fixed" || overrides.outcome === "review-rejected" ? "OK" : "NOT_RUN",
    prUrl: null,
    review: "APPROVE",
    note: "Done.",
    characterization: { files: [], note: "" },
    tirion: {
      ok: overrides.outcome !== "tirion-failed",
      exitCode: overrides.outcome === "tirion-failed" ? 1 : 0,
      outcome: overrides.outcome === "tirion-failed" ? "failed" : "completed",
      sessionId: "sess_fixture",
      durationMs: 1_000,
      finalText: "Fixture summary."
    },
    at: "2026-12-20T19:05:00.000Z",
    ...overrides
  };
}

function makePlan(date: string, keys: string[]): NightPlan {
  return {
    date,
    createdAt: "2026-12-20T19:00:00.000Z",
    baseBranch: "master",
    scanned: 50,
    issues: keys.map((key, index) => ({
      key,
      rule: "javascript:S3776",
      message: "Refactor this function.",
      file: "src/example.js",
      line: index + 1,
      severity: "CRITICAL",
      type: "CODE_SMELL",
      status: "done",
      attempts: 1
    }))
  };
}

function writeCheckpoint(runsDir: string, date: string, issueKey: string, diff: string): void {
  writeJson(join(runsDir, date, "checkpoints", `${issueKey}.json`), {
    savedAt: "2026-12-20T19:04:00.000Z",
    checkpoint: {
      superstep: 9,
      phase: "finished",
      state: {
        input: { key: issueKey },
        nodes: { diff: { content: { diff } } }
      }
    }
  });
}

function writeResults(runsDir: string, date: string, results: IssueResult[]): void {
  for (const result of results) {
    writeJson(join(runsDir, date, "results", `${result.issueKey}.json`), result);
  }
  writeFileSync(join(runsDir, date, "MORNING_REPORT.md"), "# Fixture morning report\n");
}

function buildFixture(): string {
  const root = tempDir("nightshift-dashboard-");
  const runsDir = join(root, "runs");

  // Night 2026-12-21: clean 6.5 h shift with fixed PR, rejected draft, failed and uncharacterized runs.
  const date = "2026-12-21";
  writeJson(join(runsDir, date, "plan.json"), makePlan(date, ["KEY-FIX", "KEY-REJ", "KEY-FAIL", "KEY-UNCHAR"]));
  const fixedDiff = "+const helper = (value) => value;\n";
  const rejectedDiff = "x".repeat(12_000);
  writeCheckpoint(runsDir, date, "KEY-FIX", fixedDiff);
  writeCheckpoint(runsDir, date, "KEY-REJ", rejectedDiff);
  writeResults(runsDir, date, [
    makeResult({
      issueKey: "KEY-FIX",
      outcome: "fixed",
      prUrl: "https://github.com/example/tgen/pull/7",
      review: "APPROVE: clean refactor, behaviour preserved.",
      note: "Draft PR marked ready: https://github.com/example/tgen/pull/7",
      characterization: { files: ["test/example.test.js"], note: "" },
      at: "2026-12-20T19:05:00.000Z"
    }),
    makeResult({
      issueKey: "KEY-REJ",
      outcome: "review-rejected",
      review: "REJECT: arguments[7] hack games the rule; refactor to an options object instead of hiding the 8th parameter.",
      note: "Reviewer did not approve the diff: REJECT: arguments[7] hack games the rule; refactor to an options object instead of hiding the 8th parameter.",
      at: "2026-12-20T19:15:00.000Z"
    }),
    makeResult({
      issueKey: "KEY-FAIL",
      outcome: "tirion-failed",
      message: "Move <script>alert(1)</script> to the outer scope.",
      review: "APPROVE",
      note: "Tirion exited 1 ([object Object]). Planted /Users/alice/secret/path and token ghp_abcdefghijklmnopqrstuvwx plus webhook https://hooks.slack.com/services/T000/B000/XXXX. Branch left for review.",
      at: "2026-12-20T19:25:00.000Z"
    }),
    makeResult({
      issueKey: "KEY-UNCHAR",
      outcome: "uncharacterized",
      review: "APPROVE",
      note: "Tests passed but the changed code is not exercised by tests on the branch.",
      testsOk: true,
      at: "2026-12-20T19:35:00.000Z"
    })
  ]);
  const tick = (at: string) => at;
  const events21: Array<Record<string, unknown>> = [
    { at: "2026-12-20T19:00:00.000Z", kind: "shift.start", date, hours: 6.5 },
    { at: tick("2026-12-20T19:00:00.000Z"), kind: "tick.due", tickAt: "2026-12-20T19:00:00.000Z", date },
    { at: tick("2026-12-20T19:00:00.000Z"), kind: "night.start", tickAt: "2026-12-20T19:00:00.000Z", date },
    {
      at: tick("2026-12-20T19:00:01.000Z"),
      kind: "scout.plan",
      tickAt: "2026-12-20T19:00:00.000Z",
      date,
      scanned: 50,
      selected: 4
    },
    {
      at: tick("2026-12-20T19:00:02.000Z"),
      kind: "issue.start",
      tickAt: "2026-12-20T19:00:00.000Z",
      issueKey: "KEY-FIX",
      rule: "javascript:S3776",
      file: "src/example.js"
    },
    {
      at: tick("2026-12-20T19:00:10.000Z"),
      kind: "tirion.fix.done",
      tickAt: "2026-12-20T19:00:00.000Z",
      issueKey: "KEY-FIX",
      ok: true,
      durationMs: 12_000
    },
    {
      at: tick("2026-12-20T19:00:12.000Z"),
      kind: "reviewer.call",
      tickAt: "2026-12-20T19:00:00.000Z",
      issueKey: "KEY-FIX",
      usage: { providerReportedCost: 0.0012, totalTokens: 100 }
    },
    {
      at: tick("2026-12-20T19:00:13.000Z"),
      kind: "verify.sonar_after",
      tickAt: "2026-12-20T19:00:00.000Z",
      issueKey: "KEY-FIX",
      sonarAfter: "clear"
    },
    {
      at: tick("2026-12-20T19:00:14.000Z"),
      kind: "verify.done",
      tickAt: "2026-12-20T19:00:00.000Z",
      issueKey: "KEY-FIX",
      gateStatus: "OK",
      sonarAfter: "clear"
    },
    {
      at: tick("2026-12-20T19:00:15.000Z"),
      kind: "pr.draft",
      tickAt: "2026-12-20T19:00:00.000Z",
      issueKey: "KEY-FIX",
      prUrl: "https://github.com/example/tgen/pull/7",
      number: 7
    },
    {
      at: tick("2026-12-20T19:00:16.000Z"),
      kind: "issue.published",
      tickAt: "2026-12-20T19:00:00.000Z",
      issueKey: "KEY-FIX",
      outcome: "fixed",
      prUrl: "https://github.com/example/tgen/pull/7",
      gateStatus: "OK"
    },
    {
      at: tick("2026-12-20T19:00:16.000Z"),
      kind: "issue.final",
      tickAt: "2026-12-20T19:00:00.000Z",
      issueKey: "KEY-FIX",
      outcome: "fixed"
    },
    {
      at: tick("2026-12-20T19:00:16.000Z"),
      kind: "night.resume",
      tickAt: "2026-12-20T19:00:00.000Z",
      date,
      skippedFinished: 0,
      pending: 3,
      restarted: false
    },
    // Three idle heartbeat ticks collapse into one timeline row.
    { at: "2026-12-20T19:05:00.000Z", kind: "tick.idle", tickAt: "2026-12-20T19:05:00.000Z" },
    { at: "2026-12-20T19:06:00.000Z", kind: "tick.idle", tickAt: "2026-12-20T19:06:00.000Z" },
    { at: "2026-12-20T19:07:00.000Z", kind: "tick.idle", tickAt: "2026-12-20T19:07:00.000Z" },
    { at: tick("2026-12-20T19:10:00.000Z"), kind: "tick.due", tickAt: "2026-12-20T19:10:00.000Z", date },
    {
      at: tick("2026-12-20T19:10:00.000Z"),
      kind: "night.resume",
      tickAt: "2026-12-20T19:10:00.000Z",
      date,
      skippedFinished: 1,
      pending: 3,
      restarted: false
    },
    {
      at: tick("2026-12-20T19:10:01.000Z"),
      kind: "issue.start",
      tickAt: "2026-12-20T19:10:00.000Z",
      issueKey: "KEY-REJ",
      rule: "javascript:S107",
      file: "src/example.js"
    },
    {
      at: tick("2026-12-20T19:10:10.000Z"),
      kind: "tirion.fix.done",
      tickAt: "2026-12-20T19:10:00.000Z",
      issueKey: "KEY-REJ",
      ok: true,
      durationMs: 5_000
    },
    {
      at: tick("2026-12-20T19:10:11.000Z"),
      kind: "reviewer.call",
      tickAt: "2026-12-20T19:10:00.000Z",
      issueKey: "KEY-REJ",
      usage: { providerReportedCost: 0.0008, totalTokens: 80 }
    },
    {
      at: tick("2026-12-20T19:10:12.000Z"),
      kind: "verify.sonar_after",
      tickAt: "2026-12-20T19:10:00.000Z",
      issueKey: "KEY-REJ",
      sonarAfter: "clear"
    },
    {
      at: tick("2026-12-20T19:10:13.000Z"),
      kind: "verify.done",
      tickAt: "2026-12-20T19:10:00.000Z",
      issueKey: "KEY-REJ",
      gateStatus: "OK",
      sonarAfter: "clear"
    },
    {
      at: tick("2026-12-20T19:10:14.000Z"),
      kind: "pr.draft",
      tickAt: "2026-12-20T19:10:00.000Z",
      issueKey: "KEY-REJ",
      prUrl: "https://github.com/example/tgen/pull/8",
      number: 8
    },
    {
      at: tick("2026-12-20T19:10:15.000Z"),
      kind: "issue.published",
      tickAt: "2026-12-20T19:10:00.000Z",
      issueKey: "KEY-REJ",
      outcome: "review-rejected",
      prUrl: null,
      gateStatus: "OK"
    },
    {
      at: tick("2026-12-20T19:10:15.000Z"),
      kind: "issue.final",
      tickAt: "2026-12-20T19:10:00.000Z",
      issueKey: "KEY-REJ",
      outcome: "review-rejected"
    },
    { at: tick("2026-12-20T19:20:00.000Z"), kind: "tick.due", tickAt: "2026-12-20T19:20:00.000Z", date },
    {
      at: tick("2026-12-20T19:20:01.000Z"),
      kind: "issue.start",
      tickAt: "2026-12-20T19:20:00.000Z",
      issueKey: "KEY-FAIL",
      rule: "javascript:S7721",
      file: "src/example.js"
    },
    {
      at: tick("2026-12-20T19:20:10.000Z"),
      kind: "tirion.fix.done",
      tickAt: "2026-12-20T19:20:00.000Z",
      issueKey: "KEY-FAIL",
      ok: false,
      durationMs: 7_000
    },
    {
      at: tick("2026-12-20T19:20:11.000Z"),
      kind: "reviewer.call",
      tickAt: "2026-12-20T19:20:00.000Z",
      issueKey: "KEY-FAIL",
      usage: { providerReportedCost: 0.0004, totalTokens: 40 }
    },
    {
      at: tick("2026-12-20T19:20:12.000Z"),
      kind: "verify.skipped",
      tickAt: "2026-12-20T19:20:00.000Z",
      issueKey: "KEY-FAIL",
      reason: "no fix commit"
    },
    {
      at: tick("2026-12-20T19:20:13.000Z"),
      kind: "issue.published",
      tickAt: "2026-12-20T19:20:00.000Z",
      issueKey: "KEY-FAIL",
      outcome: "tirion-failed",
      gateStatus: "NOT_RUN"
    },
    {
      at: tick("2026-12-20T19:20:13.000Z"),
      kind: "issue.final",
      tickAt: "2026-12-20T19:20:00.000Z",
      issueKey: "KEY-FAIL",
      outcome: "tirion-failed"
    },
    { at: tick("2026-12-20T19:30:00.000Z"), kind: "tick.due", tickAt: "2026-12-20T19:30:00.000Z", date },
    {
      at: tick("2026-12-20T19:30:01.000Z"),
      kind: "issue.start",
      tickAt: "2026-12-20T19:30:00.000Z",
      issueKey: "KEY-UNCHAR",
      rule: "javascript:S7721",
      file: "src/example.js"
    },
    {
      at: tick("2026-12-20T19:30:10.000Z"),
      kind: "tirion.fix.done",
      tickAt: "2026-12-20T19:30:00.000Z",
      issueKey: "KEY-UNCHAR",
      ok: true,
      durationMs: 3_000
    },
    {
      at: tick("2026-12-20T19:30:11.000Z"),
      kind: "reviewer.call",
      tickAt: "2026-12-20T19:30:00.000Z",
      issueKey: "KEY-UNCHAR",
      usage: { providerReportedCost: 0.0003, totalTokens: 30 }
    },
    {
      at: tick("2026-12-20T19:30:12.000Z"),
      kind: "verify.uncharacterized",
      tickAt: "2026-12-20T19:30:00.000Z",
      issueKey: "KEY-UNCHAR",
      reason: "uncovered changed lines: src/example.js:10"
    },
    {
      at: tick("2026-12-20T19:30:13.000Z"),
      kind: "issue.published",
      tickAt: "2026-12-20T19:30:00.000Z",
      issueKey: "KEY-UNCHAR",
      outcome: "uncharacterized",
      gateStatus: "NOT_RUN"
    },
    {
      at: tick("2026-12-20T19:30:13.000Z"),
      kind: "issue.final",
      tickAt: "2026-12-20T19:30:00.000Z",
      issueKey: "KEY-UNCHAR",
      outcome: "uncharacterized"
    },
    {
      at: "2026-12-21T01:30:00.000Z",
      kind: "shift.stop",
      date,
      durationMs: 23_400_000,
      ticks: 7,
      ran: 4,
      idle: 3,
      errors: 0,
      reason: "duration"
    }
  ];
  writeJsonl(join(runsDir, `${date}.jsonl`), events21);

  // Night 2026-12-22: separate live pull-the-plug run (no tickAt; grouped by issue/resume).
  const plugDate = "2026-12-22";
  writeJson(join(runsDir, plugDate, "plan.json"), makePlan(plugDate, ["KEY-DONE", "KEY-RESUMED"]));
  writeCheckpoint(runsDir, plugDate, "KEY-DONE", "+const a = 1;\n");
  writeCheckpoint(runsDir, plugDate, "KEY-RESUMED", "+const b = 2;\n");
  writeResults(runsDir, plugDate, [
    makeResult({
      issueKey: "KEY-DONE",
      outcome: "fixed",
      prUrl: "https://github.com/example/tgen/pull/11",
      review: "APPROVE: done first.",
      note: "Draft PR marked ready: https://github.com/example/tgen/pull/11",
      at: "2026-12-21T06:06:45.000Z"
    }),
    makeResult({
      issueKey: "KEY-RESUMED",
      outcome: "fixed",
      prUrl: "https://github.com/example/tgen/pull/12",
      review: "APPROVE: resumed and finished.",
      note: "Draft PR marked ready: https://github.com/example/tgen/pull/12",
      at: "2026-12-21T06:09:21.000Z"
    })
  ]);
  const events22: Array<Record<string, unknown>> = [
    { at: "2026-12-21T06:01:22.000Z", kind: "night.start", date: plugDate, restarted: false },
    {
      at: "2026-12-21T06:01:24.000Z",
      kind: "issue.start",
      issueKey: "KEY-DONE",
      rule: "javascript:S3776",
      file: "src/example.js"
    },
    { at: "2026-12-21T06:01:30.000Z", kind: "tirion.fix.done", issueKey: "KEY-DONE", ok: true, durationMs: 1_000 },
    {
      at: "2026-12-21T06:01:31.000Z",
      kind: "reviewer.call",
      issueKey: "KEY-DONE",
      usage: { providerReportedCost: 0.0005, totalTokens: 50 }
    },
    {
      at: "2026-12-21T06:01:32.000Z",
      kind: "verify.sonar_after",
      issueKey: "KEY-DONE",
      sonarAfter: "clear"
    },
    { at: "2026-12-21T06:01:33.000Z", kind: "verify.done", issueKey: "KEY-DONE", gateStatus: "OK" },
    {
      at: "2026-12-21T06:01:34.000Z",
      kind: "pr.draft",
      issueKey: "KEY-DONE",
      prUrl: "https://github.com/example/tgen/pull/11",
      number: 11
    },
    {
      at: "2026-12-21T06:01:35.000Z",
      kind: "issue.published",
      issueKey: "KEY-DONE",
      outcome: "fixed",
      prUrl: "https://github.com/example/tgen/pull/11",
      gateStatus: "OK"
    },
    {
      at: "2026-12-21T06:01:35.000Z",
      kind: "issue.final",
      issueKey: "KEY-DONE",
      outcome: "fixed"
    },
    {
      at: "2026-12-21T06:07:03.000Z",
      kind: "issue.start",
      issueKey: "KEY-RESUMED",
      rule: "javascript:S3358",
      file: "src/example.js"
    },
    { at: "2026-12-21T06:07:32.000Z", kind: "tirion.fix.start", issueKey: "KEY-RESUMED" },
    { at: "2026-12-21T06:07:42.000Z", kind: "night.start", date: plugDate, restarted: true },
    {
      at: "2026-12-21T06:07:42.000Z",
      kind: "night.resume",
      date: plugDate,
      skippedFinished: 1,
      pending: 1,
      restarted: true
    },
    {
      at: "2026-12-21T06:07:42.000Z",
      kind: "issue.resume",
      issueKey: "KEY-RESUMED",
      superstep: 2,
      completed: ["issue", "branch", "characterize"],
      next: ["fix"]
    },
    { at: "2026-12-21T06:07:42.000Z", kind: "tirion.fix.start", issueKey: "KEY-RESUMED" },
    { at: "2026-12-21T06:08:03.000Z", kind: "tirion.fix.done", issueKey: "KEY-RESUMED", ok: true, durationMs: 2_000 },
    {
      at: "2026-12-21T06:08:04.000Z",
      kind: "reviewer.call",
      issueKey: "KEY-RESUMED",
      usage: { providerReportedCost: 0.00025, totalTokens: 25 }
    },
    {
      at: "2026-12-21T06:08:05.000Z",
      kind: "verify.sonar_after",
      issueKey: "KEY-RESUMED",
      sonarAfter: "clear"
    },
    { at: "2026-12-21T06:08:06.000Z", kind: "verify.done", issueKey: "KEY-RESUMED", gateStatus: "OK" },
    {
      at: "2026-12-21T06:08:07.000Z",
      kind: "pr.draft",
      issueKey: "KEY-RESUMED",
      prUrl: "https://github.com/example/tgen/pull/12",
      number: 12
    },
    {
      at: "2026-12-21T06:08:08.000Z",
      kind: "issue.published",
      issueKey: "KEY-RESUMED",
      outcome: "fixed",
      prUrl: "https://github.com/example/tgen/pull/12",
      gateStatus: "OK"
    },
    {
      at: "2026-12-21T06:08:08.000Z",
      kind: "issue.final",
      issueKey: "KEY-RESUMED",
      outcome: "fixed"
    }
  ];
  writeJsonl(join(runsDir, `${plugDate}.jsonl`), events22);
  return runsDir;
}

describe("dashboard helpers", () => {
  it("parses verdicts fail-closed and shortens rules", () => {
    expect(parseVerdict("APPROVE: looks good").verdict).toBe("APPROVE");
    expect(parseVerdict("**REJECT:** arguments[7] hack").verdict).toBe("REJECT");
    expect(parseVerdict("**REJECT:** arguments[7] hack").reason).toBe("arguments[7] hack");
    expect(parseVerdict("").verdict).toBe("UNKNOWN");
    expect(parseVerdict("maybe").verdict).toBe("UNKNOWN");
    expect(shortRule("javascript:S3776")).toBe("S3776");
    expect(shortRule("S107")).toBe("S107");
  });

  it("redacts home paths, tokens and webhook URLs", () => {
    const text = redactText("/Users/alice/project ghp_abcdefghijklmnopqrstuvwx https://hooks.slack.com/services/T/B/X");
    expect(text).not.toContain("/Users/alice");
    expect(text).not.toContain("ghp_");
    expect(text).not.toContain("hooks.slack.com");
    expect(text).toContain("<local>");
    expect(text).toContain("<redacted-token>");
    expect(text).toContain("<redacted-webhook>");
  });
});

describe("dashboard model and HTML", () => {
  it("loads every night with plan artifacts and builds the headline counts", () => {
    const runsDir = buildFixture();
    const data = loadDashboardData(runsDir);
    expect(data.map((night) => night.date)).toEqual(["2026-12-21", "2026-12-22"]);
    const model = buildDashboardModel(data, { repoUrl: "https://github.com/example/nightshift-crew" });
    expect(model.defaultDate).toBe("2026-12-21");
    expect(model.nights).toHaveLength(2);
    const night = model.nights[0]!;
    expect(night.summary).toMatchObject({
      attempted: 4,
      prsOpened: 2,
      ready: 1,
      draftRefused: 1,
      noPr: 2,
      fixed: 1,
      needsAttention: 3,
      merged: 0,
      reviewerApprove: 3,
      reviewerReject: 1,
      reviewerCalls: 4,
      scanned: 50,
      planned: 4,
      ticks: 7,
      ran: 4,
      idle: 3,
      errors: 0
    });
    expect(night.summary.durationMs).toBe(23_400_000);
    expect(night.summary.reviewerCostUsd).toBeCloseTo(0.0027, 10);
    expect(night.reviewerCostUsd).toBeCloseTo(0.0027, 10);
    expect(model.nights[1]!.summary).toMatchObject({ attempted: 2, prsOpened: 2, ready: 2, needsAttention: 0 });
  });

  it("groups timeline ticks, collapses idle heartbeats and shows resume markers only for real resumes", () => {
    const runsDir = buildFixture();
    const model = buildDashboardModel(loadDashboardData(runsDir), { repoUrl: "https://github.com/example/nightshift-crew" });
    const clean = model.nights[0]!;
    expect(clean.timeline.filter((tick) => tick.kind === "work")).toHaveLength(4);
    const idleRows = clean.timeline.filter((tick) => tick.kind === "idle");
    expect(idleRows).toHaveLength(1);
    expect(idleRows[0]!.idleCount).toBe(3);
    expect(clean.timeline.filter((tick) => tick.kind === "work").map((tick) => tick.outcome)).toEqual([
      "fixed",
      "review-rejected",
      "tirion-failed",
      "uncharacterized"
    ]);
    expect(clean.resume.cleanSpan?.durationMs).toBe(23_400_000);
    expect(clean.resume.restarted).toHaveLength(0);
    expect(clean.resume.withinShiftSkips).toBe(2);

    const plug = model.nights[1]!;
    const workTicks = plug.timeline.filter((tick) => tick.kind === "work");
    expect(workTicks).toHaveLength(3);
    expect(workTicks[1]!.outcome).toBe("interrupted");
    expect(workTicks[2]!.issueResume).toMatchObject({
      issueKey: "KEY-RESUMED",
      superstep: 2,
      completed: ["issue", "branch", "characterize"],
      next: ["fix"]
    });
    expect(plug.resume.cleanSpan).toBeUndefined();
    expect(plug.resume.restarted).toHaveLength(1);
    expect(plug.resume.restarted[0]!.skippedFinished).toBe(1);
    expect(plug.resume.restarted[0]!.issueResumes[0]!.superstep).toBe(2);
    expect(plug.resume.repeatedInFlight).toEqual([{ issueKey: "KEY-RESUMED", fixStarts: 2 }]);

    const html = renderDashboardHtml(model);
    expect(html).toContain("CRASH RESUME · skipped 1 finished · 1 pending");
    expect(html).not.toContain("CRASH RESUME · skipped 0");
    expect(html).toContain("RESUME KEY-RESUMED");
    expect(html).toContain("from superstep 2");
    expect(html).toContain("completed: issue, branch, characterize");
    expect(html).toContain("next: fix");
    expect(html).toContain("not crash resumes");
  });

  it("renders PR cards with gate, sonar_after, Reviewer verdict, diff size and the two honest stories", () => {
    const runsDir = buildFixture();
    const model = buildDashboardModel(loadDashboardData(runsDir), { repoUrl: "https://github.com/example/nightshift-crew" });
    const night = model.nights[0]!;
    expect(night.prCards).toHaveLength(2);
    const fixed = night.prCards[0]!;
    expect(fixed).toMatchObject({
      prNumber: 7,
      ready: true,
      topReady: true,
      gateStatus: "OK",
      sonarAfter: "clear",
      reviewerVerdict: "APPROVE",
      reviewInputChars: "+const helper = (value) => value;\n".length,
      reviewInputTruncated: false,
      changedFileCount: 2
    });
    expect(fixed.characterizationFiles).toEqual(["test/example.test.js"]);
    const rejected = night.prCards[1]!;
    expect(rejected).toMatchObject({
      prNumber: 8,
      ready: false,
      topReady: false,
      gateStatus: "OK",
      sonarAfter: "clear",
      reviewerVerdict: "REJECT",
      reviewInputChars: 12_000,
      reviewInputTruncated: true
    });
    expect(rejected.reviewerReason).toContain("arguments[7]");
    expect(rejected.honestCallout).toContain("Gate OK and the rule is gone");
    expect(rejected.honestCallout).toContain("12,000-character cap");
    expect(night.prCards.filter((card) => card.topReady)).toHaveLength(1);

    const html = renderDashboardHtml(model);
    expect(html).toContain("PR #7");
    expect(html).toContain("PR #8");
    expect(html).toContain("Top 3 ready PR");
    expect(html).toContain("Gate OK and the rule is gone, but the Reviewer rejected this diff");
    expect(html).toContain("arguments[7] hack games the rule");
    expect(html).toContain("12,000 chars");
    expect(html).toContain("truncated at 12k cap");
    expect(html).toContain("Gate</span> <strong>OK</strong>");
    expect(html).toContain("Fixed rule</span> clear");
    expect(html).toContain("Night at a glance");
    expect(html).toContain("Review ready PRs");
    expect(html).toContain("Review first");
    expect(html).toContain("https://sonarqube.us/project/overview?id=shreepalgoyal_nightshift-crew");
  });

  it("lists every non-fixed outcome under needs a human with a reason and next step", () => {
    const runsDir = buildFixture();
    const model = buildDashboardModel(loadDashboardData(runsDir), { repoUrl: "https://github.com/example/nightshift-crew" });
    const needs = model.nights[0]!.needsHuman;
    expect(needs.map((item) => item.outcome)).toEqual(["review-rejected", "tirion-failed", "uncharacterized"]);
    const rejected = needs[0]!;
    expect(rejected.draftPrUrl).toBe("https://github.com/example/tgen/pull/8");
    expect(rejected.reason).toContain("arguments[7]");
    expect(rejected.testsStatus).toBe("passed");
    const failed = needs[1]!;
    expect(failed.draftPrUrl).toBeNull();
    expect(failed.testsStatus).toBe("not run");
    expect(failed.gateStatus).toBe("NOT_RUN");
    expect(failed.nextStep).toContain("Tests were not run");
    const uncharacterized = needs[2]!;
    expect(uncharacterized.nextStep).toContain("Add tests that exercise the changed lines");

    const html = renderDashboardHtml(model);
    expect(html).toContain("Reviewer rejected the diff");
    expect(html).toContain("Tirion could not finish the fix");
    expect(html).toContain("Test does not exercise the change");
    expect(html).toContain("What a person can do");
    expect(html).toContain("Draft PR");
    expect(html).toContain("pull/8");
  });

  it("sums Reviewer cost exactly and keeps external spend labelled separately with evidence links", () => {
    const runsDir = buildFixture();
    const model = buildDashboardModel(loadDashboardData(runsDir), { repoUrl: "https://github.com/example/nightshift-crew" });
    const night = model.nights[0]!;
    expect(night.reviewerCalls).toBe(4);
    expect(night.reviewerCostUsd).toBeCloseTo(0.0027, 10);
    expect(night.externalSpend?.amountUsd).toBe(0.056);
    expect(night.externalSpend?.source).toBe("docs/OVERNIGHT_RUN.md");
    expect(night.evidence.rawLog).toBe("https://github.com/example/nightshift-crew/blob/main/runs/2026-12-21.jsonl");
    expect(night.evidence.plan).toContain("runs/2026-12-21/plan.json");
    expect(night.evidence.results).toContain("runs/2026-12-21/results");
    expect(night.evidence.checkpoints).toContain("runs/2026-12-21/checkpoints");
    expect(night.evidence.morningReport).toContain("runs/2026-12-21/MORNING_REPORT.md");
    const html = renderDashboardHtml(model);
    expect(html).toContain("$0.002700");
    expect(html).toContain("Sum of <code>reviewer.call.usage.providerReportedCost</code> across 4 call(s)");
    expect(html).toContain("External spend (measured outside the log)");
    expect(html).toContain("~$0.056");
    expect(html).toContain("Raw JSONL log");
    expect(html).toContain("https://github.com/example/nightshift-crew/blob/main/runs/2026-12-21.jsonl");
    expect(html).toContain("MORNING_REPORT.md");
  });

  it("is offline and self-contained: inline CSS/JS only, no external assets or CDN", () => {
    const runsDir = buildFixture();
    const html = renderDashboardHtml(buildDashboardModel(loadDashboardData(runsDir), { repoUrl: "https://github.com/example/nightshift-crew" }));
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("<style>");
    expect(html).not.toMatch(/<link\b/i);
    expect(html).not.toMatch(/<script[^>]+\bsrc\s*=/i);
    expect(html).not.toMatch(/@import/i);
    expect(html).not.toMatch(/url\(\s*['"]?https?:/i);
    expect(html).not.toMatch(/cdn\./i);
    expect(html).not.toMatch(/fonts\.googleapis/i);
    expect(html).not.toMatch(/<img[^>]+\bsrc\s*=\s*["']https?:/i);
    expect(html).toContain("data-night-tab=\"2026-12-21\"");
    expect(html).toContain("data-night-tab=\"2026-12-22\"");
    expect(html).toContain("data-night-panel=\"2026-12-21\"");
    expect(html).toContain("data-night-panel=\"2026-12-22\" hidden");
  });

  it("redacts planted paths, tokens and webhooks and escapes planted HTML", () => {
    const runsDir = buildFixture();
    const html = renderDashboardHtml(buildDashboardModel(loadDashboardData(runsDir), { repoUrl: "https://github.com/example/nightshift-crew" }));
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("/Users/alice");
    expect(html).not.toContain("ghp_abcdefghijklmnopqrstuvwx");
    expect(html).not.toContain("hooks.slack.com");
    expect(html).toContain("&lt;local&gt;");
    expect(() => assertSafeDashboardHtml(html)).not.toThrow();
    expect(() => assertSafeDashboardHtml("<p>/Users/bob/project</p>")).toThrow(/sensitive pattern/);
    expect(() => assertSafeDashboardHtml("<p>ghp_abcdefghijklmnopqrstuvwx</p>")).toThrow(/sensitive pattern/);
    expect(() => assertSafeDashboardHtml("<p>https://hooks.slack.com/services/T/B/X</p>")).toThrow(/sensitive pattern/);
  });

  it("renders byte-identical HTML twice and writes the file through writeDashboard", () => {
    const runsDir = buildFixture();
    const first = renderDashboardHtml(buildDashboardModel(loadDashboardData(runsDir), { repoUrl: "https://github.com/example/nightshift-crew" }));
    const second = renderDashboardHtml(buildDashboardModel(loadDashboardData(runsDir), { repoUrl: "https://github.com/example/nightshift-crew" }));
    expect(first).toBe(second);
    const outPath = join(tempDir("nightshift-dashboard-out-"), "docs", "index.html");
    const written = writeDashboard(runsDir, outPath, { repoUrl: "https://github.com/example/nightshift-crew" });
    expect(existsSync(outPath)).toBe(true);
    expect(readFileSync(outPath, "utf8")).toBe(written.html);
    expect(written.html).toBe(first);
  });

  it("runs through the CLI dashboard command with --runs, --out and --date", async () => {
    const runsDir = buildFixture();
    const root = tempDir("nightshift-dashboard-cli-");
    const outPath = join(root, "docs", "index.html");
    const out: string[] = [];
    const err: string[] = [];
    const io = { out: (text: string) => out.push(text), err: (text: string) => err.push(text) };
    expect(await runCli(["dashboard", "--root", root, "--runs", runsDir, "--out", outPath, "--date", "2026-12-22", "--json"], io)).toBe(0);
    expect(err.join("")).toBe("");
    const parsed = JSON.parse(out.join("")) as { path: string; defaultDate: string; nights: Array<{ date: string }> };
    expect(parsed.path).toBe(outPath);
    expect(parsed.defaultDate).toBe("2026-12-22");
    expect(parsed.nights.map((night) => night.date)).toEqual(["2026-12-21", "2026-12-22"]);
    expect(existsSync(outPath)).toBe(true);
    const html = readFileSync(outPath, "utf8");
    expect(html).toContain("Night Shift Crew — Morning Dashboard");
    expect(html).toContain("data-night-panel=\"2026-12-22\"");
  });
});
