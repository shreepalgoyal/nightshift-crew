import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { runShift } from "./shift.js";
import { lockPath, readJson } from "./state.js";
import { schedulePath, type NightSchedule } from "./tick.js";
import { mockConfig, tempDir } from "./test-utils.js";

function readLog(root: string): Array<{ kind: string; [key: string]: unknown }> {
  const runs = join(root, "runs");
  const files = existsSync(runs) ? readdirSync(runs) : [];
  return files
    .filter((file) => file.endsWith(".jsonl"))
    .flatMap((file) => readFileSync(join(runs, file), "utf8").trim().split("\n"))
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { kind: string });
}


describe("shift supervisor", () => {
  it("stays alive for the whole shift, waking on each interval, and logs start, ticks and stop", async () => {
    const root = tempDir();
    const config = mockConfig(root, { intervalMs: 1_000, pollMs: 100 });
    let nowMs = Date.now();
    const startMs = nowMs;
    const summary = await runShift(config, {
      durationMs: 2_500,
      pollMs: 100,
      now: () => nowMs,
      sleep: async (ms) => {
        nowMs += ms;
      }
    });

    expect(summary).toMatchObject({ reason: "duration", signal: null, errors: 0, ran: 3, idle: 23, ticks: 26, durationMs: 2_500 });
    expect(summary.endedAt > summary.startedAt).toBe(true);

    const events = readLog(root);
    const kinds = events.map((event) => event.kind);
    expect(kinds.filter((kind) => kind === "tick.done")).toHaveLength(3);
    expect(kinds).toContain("shift.start");
    expect(kinds).toContain("shift.stop");
    const stop = events.find((event) => event.kind === "shift.stop")!;
    expect(stop).toMatchObject({ ran: 3, idle: 23, reason: "duration" });
    const start = events.find((event) => event.kind === "shift.start")!;
    expect(start).toMatchObject({ pollMs: 100, mock: true, model: "echo", stopAt: new Date(startMs + 2_500).toISOString() });
  });

  it("finishes the in-flight tick and stops cleanly on a signal", async () => {
    const root = tempDir();
    const config = mockConfig(root, { intervalMs: 600_000, pollMs: 50 });
    let nowMs = Date.now();
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const signalTarget = {
      on: (event: string, listener: (...args: unknown[]) => void) => {
        const set = listeners.get(event) ?? new Set();
        set.add(listener);
        listeners.set(event, set);
      },
      off: (event: string, listener: (...args: unknown[]) => void) => {
        listeners.get(event)?.delete(listener);
      }
    } as unknown as Pick<NodeJS.Process, "on" | "off">;

    const summary = await runShift(config, {
      durationMs: 600_000,
      pollMs: 50,
      handleSignals: true,
      signalTarget,
      now: () => nowMs,
      sleep: async (ms) => {
        nowMs += ms;
        for (const listener of listeners.get("SIGINT") ?? []) listener();
      }
    });

    expect(summary).toMatchObject({ reason: "signal", signal: "SIGINT", ran: 1, ticks: 1, errors: 0 });
    expect(listeners.get("SIGINT")?.size ?? 0).toBe(0);
    expect(listeners.get("SIGTERM")?.size ?? 0).toBe(0);
    const stop = readLog(root).find((event) => event.kind === "shift.stop")!;
    expect(stop).toMatchObject({ reason: "signal", signal: "SIGINT" });
  });

  it("counts a tick error and then resumes as soon as the blocking lock disappears", async () => {
    const root = tempDir();
    const config = mockConfig(root, { intervalMs: 600_000, pollMs: 100, lockStaleMs: 600_000 });
    const lock = lockPath(config);
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));

    let nowMs = Date.now();
    let release: (() => void) | undefined;
    const summary = await runShift(config, {
      durationMs: 300,
      pollMs: 100,
      now: () => nowMs,
      sleep: async (ms) => {
        nowMs += ms;
        // Release the lock after the first failed tick so the active schedule resumes.
        if (!release) release = () => writeFileSync(lock, JSON.stringify({ pid: 999_999_999, at: new Date().toISOString() }));
        release();
      }
    });

    expect(summary).toMatchObject({ reason: "duration", errors: 1, ran: 1 });
    const resumed = readJson<NightSchedule>(schedulePath(config))!;
    expect(resumed.activeDate).toBeNull();
    expect(resumed.lastRunAt).not.toBeNull();
    const kinds = readLog(root).map((event) => event.kind);
    expect(kinds).toContain("tick.error");
    expect(kinds).toContain("tick.done");
  });

  it("uses the requested logical date for the log and tick state", async () => {
    const root = tempDir();
    const config = mockConfig(root, { intervalMs: 600_000, pollMs: 100 });
    let nowMs = Date.parse("2026-12-20T19:00:00.000Z");
    const summary = await runShift(config, {
      date: "2026-12-21",
      durationMs: 100,
      pollMs: 100,
      now: () => nowMs,
      sleep: async (ms) => {
        nowMs += ms;
      }
    });
    expect(summary.ran).toBe(1);
    expect(existsSync(join(root, "runs", "2026-12-21.jsonl"))).toBe(true);
    expect(existsSync(join(root, "runs", "2026-12-20.jsonl"))).toBe(false);
    const planFile = join(root, ".omega", "nights", "2026-12-21", "plan.json");
    expect(existsSync(planFile)).toBe(true);
  });

  it("supports an indefinite shift that runs until a signal arrives", async () => {
    const root = tempDir();
    const config = mockConfig(root, { intervalMs: 600_000, pollMs: 25 });
    let nowMs = Date.now();
    let sleeps = 0;
    const listeners = new Set<() => void>();
    const signalTarget = {
      on: (_event: string, listener: () => void) => listeners.add(listener),
      off: (_event: string, listener: () => void) => listeners.delete(listener)
    } as unknown as Pick<NodeJS.Process, "on" | "off">;
    const summary = await runShift(config, {
      pollMs: 25,
      handleSignals: true,
      signalTarget,
      now: () => nowMs,
      sleep: async (ms) => {
        nowMs += ms;
        sleeps += 1;
        if (sleeps >= 2) for (const listener of listeners) listener();
      }
    });
    expect(summary.reason).toBe("signal");
    expect(summary.ticks).toBeGreaterThanOrEqual(2);
    expect(summary.durationMs).toBeGreaterThan(0);
  });
});
