import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseArgs, resolveDate, runCli, runDoctor, usage, type CliIo } from "./cli.js";
import { loadConfig } from "./config.js";
import { initGitRepo, mockConfig, tempDir } from "./test-utils.js";

function captureIo(): { io: CliIo; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      out: (text) => out.push(text),
      err: (text) => err.push(text)
    },
    out,
    err
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("parseArgs", () => {
  it("defaults to help and supports --help as the first argument", () => {
    expect(parseArgs([])).toEqual({ command: "help", mock: false, json: false });
    expect(parseArgs(["--help"])).toEqual({ command: "help", mock: false, json: false });
    expect(parseArgs(["plan", "-h"])).toEqual({ command: "help", mock: false, json: false });
  });

  it("parses flags for every command shape", () => {
    expect(parseArgs(["shift", "--hours", "6", "--poll-ms", "5000", "--mock", "--json"])).toEqual({
      command: "shift",
      mock: true,
      json: true,
      hours: 6,
      pollMs: 5000
    });
    expect(parseArgs(["demo", "--root", "/tmp/d", "--date", "2026-12-19", "--duration-ms", "0"])).toMatchObject({
      command: "demo",
      root: "/tmp/d",
      date: "2026-12-19",
      durationMs: 0
    });
  });

  it("rejects unknown flags, missing values and invalid numbers", () => {
    expect(() => parseArgs(["plan", "--bogus"])).toThrow(/Unknown argument/);
    expect(() => parseArgs(["plan", "--date"])).toThrow(/needs a value/);
    expect(() => parseArgs(["shift", "--hours", "six"])).toThrow(/non-negative number/);
    expect(() => parseArgs(["shift", "--hours", "-2"])).toThrow(/non-negative number/);
  });
});

describe("resolveDate and usage", () => {
  it("validates YYYY-MM-DD and defaults to today", () => {
    expect(resolveDate({ date: "2026-12-19" })).toBe("2026-12-19");
    expect(resolveDate({})).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(() => resolveDate({ date: "19-12-2026" })).toThrow(/YYYY-MM-DD/);
  });

  it("prints every command in the usage text", () => {
    const text = usage();
    for (const command of ["plan", "run", "resume", "tick", "shift", "report", "status", "doctor", "demo", "dashboard"]) {
      expect(text).toContain(` ${command}`);
    }
  });
});

describe("runCli", () => {
  it("prints usage for help and rejects unknown commands and bad flags", async () => {
    const help = captureIo();
    expect(await runCli(["help"], help.io)).toBe(0);
    expect(help.out.join("")).toContain("Night Shift Crew");

    const unknown = captureIo();
    expect(await runCli(["launch"], unknown.io)).toBe(1);
    expect(unknown.err.join("")).toContain("unknown command 'launch'");

    const bad = captureIo();
    expect(await runCli(["plan", "--nope"], bad.io)).toBe(1);
    expect(bad.err.join("")).toContain("Unknown argument: --nope");
  });

  it("runs the offline mock night end to end through plan, run, resume, status, report and tick", async () => {
    const root = tempDir("nightshift-cli-");
    const date = "2026-12-19";

    const plan = captureIo();
    expect(await runCli(["plan", "--root", root, "--mock", "--date", date], plan.io)).toBe(0);
    expect(plan.out.join("")).toContain("Planned 3 of 3 scanned SonarQube issues for 2026-12-19");
    expect(plan.out.join("")).toContain("mock-issue-1");

    const run = captureIo();
    expect(await runCli(["run", "--root", root, "--mock", "--date", date], run.io)).toBe(0);
    expect(run.out.join("")).toContain("Ran 2026-12-19: 3 processed, 2 fixed, 1 need attention");
    expect(existsSync(join(root, "MORNING_REPORT.md"))).toBe(true);

    const resume = captureIo();
    expect(await runCli(["resume", "--root", root, "--mock", "--date", date, "--json"], resume.io)).toBe(0);
    const resumed = JSON.parse(resume.out.join("")) as { results: unknown[]; report: { fixed: number } };
    expect(resumed.results).toHaveLength(3);
    expect(resumed.report.fixed).toBe(2);

    const status = captureIo();
    expect(await runCli(["status", "--root", root, "--mock", "--date", date], status.io)).toBe(0);
    expect(status.out.join("")).toContain("planned=3 processed=3 fixed=2");
    expect(status.out.join("")).toContain("mock-issue-3: gate-failed");

    const statusJson = captureIo();
    expect(await runCli(["status", "--root", root, "--mock", "--date", date, "--json"], statusJson.io)).toBe(0);
    const summary = JSON.parse(statusJson.out.join("")) as { mode: string; outcomes: Record<string, number> };
    expect(summary.mode).toBe("mock");
    expect(summary.outcomes).toEqual({ fixed: 2, "gate-failed": 1 });

    const report = captureIo();
    expect(await runCli(["report", "--root", root, "--mock", "--date", date], report.io)).toBe(0);
    const reportText = report.out.join("");
    const today = new Date().toISOString().slice(0, 10);
    expect(reportText).toContain(`# Night Shift Morning Report — ${today} (UTC)`);
    if (today !== date) expect(reportText).toContain(`logical night label \`${date}\``);

    const reportJson = captureIo();
    expect(await runCli(["report", "--root", root, "--mock", "--date", date, "--json"], reportJson.io)).toBe(0);
    expect(JSON.parse(reportJson.out.join(""))).toMatchObject({ fixed: 2, needsAttention: 1 });

    // A first tick is due immediately and lands in the same night's results (cached, never redone).
    const tick = captureIo();
    const code = await runCli(["tick", "--root", root, "--mock", "--date", date, "--json"], tick.io);
    expect(code).toBe(0);
    expect(JSON.parse(tick.out.join(""))).toMatchObject({ status: "ran", date });
  }, 30_000);

  it("fails clearly when reporting a date with no plan", async () => {
    const root = tempDir("nightshift-cli-");
    const io = captureIo();
    expect(await runCli(["report", "--root", root, "--mock", "--date", "2031-01-01"], io.io)).toBe(1);
    expect(io.err.join("")).toContain("No plan for 2031-01-01");
  });

  it("runs the demo into a chosen directory without touching the real repo", async () => {
    vi.stubEnv("NIGHTSHIFT_DEMO_STEP_MS", "0");
    const root = join(tempDir("nightshift-cli-"), "demo");
    const io = captureIo();
    expect(await runCli(["demo", "--root", root, "--json"], io.io)).toBe(0);
    const parsed = JSON.parse(io.out.join("")) as { reportPath: string; results: unknown[] };
    expect(parsed.results).toHaveLength(3);
    expect(parsed.reportPath).toBe(join(root, "MORNING_REPORT.md"));
    expect(existsSync(parsed.reportPath)).toBe(true);
  });

  it("processes the full mock plan with no pacing when .env sets issues-per-run and spacing", async () => {
    vi.stubEnv("NIGHTSHIFT_DEMO_STEP_MS", "0");
    vi.stubEnv("NIGHTSHIFT_ISSUES_PER_RUN", "1");
    vi.stubEnv("NIGHTSHIFT_ISSUE_SPACING_MS", "5000");
    try {
      const root = join(tempDir("nightshift-cli-"), "demo");
      const io = captureIo();
      expect(await runCli(["demo", "--root", root, "--json"], io.io)).toBe(0);
      const parsed = JSON.parse(io.out.join("")) as { results: { issueKey?: string; key?: string }[] };
      expect(parsed.results).toHaveLength(3);
      expect(io.out.join("")).toContain("mock-issue-3");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("runs a durable shift in mock mode for a fixed duration", async () => {
    const root = tempDir("nightshift-cli-");
    const io = captureIo();
    const code = await runCli(
      ["shift", "--root", root, "--mock", "--duration-ms", "120", "--poll-ms", "20", "--json"],
      io.io
    );
    expect(code).toBe(0);
    const summary = JSON.parse(io.out.join("")) as { reason: string; ran: number; ticks: number; errors: number };
    expect(summary).toMatchObject({ reason: "duration", ran: 1, errors: 0 });
    expect(summary.ticks).toBeGreaterThanOrEqual(1);
  });
});

describe("runDoctor", () => {
  it("reports live configuration gaps without leaking secrets", async () => {
    const root = tempDir("nightshift-cli-");
    const config = loadConfig({ repoRoot: root, mock: false, model: "" });
    const result = await runDoctor(config);
    expect(result.ok).toBe(false);
    const configCheck = result.checks.find((check) => check.name === "config")!;
    expect(configCheck.ok).toBe(false);
    expect(configCheck.detail).toMatch(/OMEGA_MODEL/);
    expect(configCheck.detail).not.toMatch(/undefined|null/);
  });

  it("passes in mock mode when git, tirion, omega and gh look healthy", async () => {
    const root = tempDir("nightshift-cli-");
    const { origin } = await initGitRepo(root);
    const work = join(root, "work");
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    for (const [name, body] of [
      ["tirion", "#!/bin/sh\necho 'tirion 0.5.0'\n"],
      ["omega", "#!/bin/sh\necho 'omega 1.5.0'\n"],
      ["gh", "#!/bin/sh\necho 'Logged in to github.com'\n"]
    ] as const) {
      const file = join(bin, name);
      writeFileSync(file, body);
      chmodSync(file, 0o755);
    }
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    const config = mockConfig(work, { tirionBin: join(bin, "tirion") });
    const result = await runDoctor(config);
    expect(result.checks.find((check) => check.name === "git remote")?.detail).toBe(origin);
    expect(result.checks.find((check) => check.name === "tirion")).toMatchObject({ ok: true, detail: "tirion 0.5.0" });
    expect(result.checks.find((check) => check.name === "model key")).toMatchObject({ ok: true });
    expect(result.ok).toBe(true);

    const io = captureIo();
    expect(await runCli(["doctor", "--root", work, "--mock"], io.io)).toBe(0);
    expect(io.out.join("")).toContain("Night Shift doctor — ready");

    const jsonIo = captureIo();
    expect(await runCli(["doctor", "--root", work, "--mock", "--json"], jsonIo.io)).toBe(0);
    expect((JSON.parse(jsonIo.out.join("")) as { ok: boolean }).ok).toBe(true);
  });
});
