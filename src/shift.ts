import { createRunLogger, nightDate } from "./logger.js";
import { tick, type TickResult } from "./tick.js";
import type { Config } from "./config.js";

export interface ShiftOptions {
  /** How long to stay on shift. Omit to run until a signal arrives. */
  hours?: number;
  /** Logical night date (YYYY-MM-DD) for state and log naming; defaults to the UTC day at start. */
  date?: string;
  /** Exact duration in ms; overrides hours (used by tests and scripts). */
  durationMs?: number;
  /** How often to wake up and check whether a tick is due. */
  pollMs?: number;
  /** Install SIGINT/SIGTERM handlers for a graceful stop after the in-flight tick. */
  handleSignals?: boolean;
  /** Injectable clock and sleep for deterministic tests. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Where to listen for SIGINT/SIGTERM. Defaults to the current process. */
  signalTarget?: Pick<NodeJS.Process, "on" | "off">;
}

export interface ShiftSummary {
  startedAt: string;
  endedAt: string;
  durationMs: number;
  ticks: number;
  ran: number;
  idle: number;
  errors: number;
  reason: "duration" | "signal";
  signal: string | null;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/**
 * The shift supervisor: stays alive for the whole night, calling `tick` on a short poll so a
 * due interval is detected promptly, and logging a start/stop pair plus every tick heartbeat in
 * runs/<UTC day>.jsonl. SIGINT/SIGTERM finish the in-flight tick and exit cleanly; SIGKILL is
 * handled by the per-issue checkpoints on the next start.
 */
export async function runShift(config: Config, options: ShiftOptions = {}): Promise<ShiftSummary> {
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;
  const pollMs = Math.max(1, options.pollMs ?? config.pollMs);
  const durationMs = options.durationMs ?? (options.hours !== undefined ? options.hours * 3_600_000 : undefined);
  const startedMs = now();
  const stopAt = durationMs !== undefined ? startedMs + Math.max(0, durationMs) : Number.POSITIVE_INFINITY;
  const startedAt = new Date(startedMs).toISOString();
  const shiftDate = options.date ?? nightDate(new Date(startedMs));
  const logger = createRunLogger(config.runsDir, shiftDate);

  let signal: string | null = null;
  const onSignal = (name: string) => () => {
    if (signal) return;
    signal = name;
  };
  const onSigint = onSignal("SIGINT");
  const onSigterm = onSignal("SIGTERM");
  const signalTarget = options.signalTarget ?? process;
  if (options.handleSignals) {
    signalTarget.on("SIGINT", onSigint);
    signalTarget.on("SIGTERM", onSigterm);
  }

  logger.event("shift.start", {
    date: shiftDate,
    hours: options.hours ?? null,
    pollMs,
    mock: config.mock,
    model: config.model,
    repoRoot: config.repoRoot,
    pid: process.pid,
    stopAt: Number.isFinite(stopAt) ? new Date(stopAt).toISOString() : null
  });

  let ticks = 0;
  let ran = 0;
  let idle = 0;
  let errors = 0;
  let reason: ShiftSummary["reason"] = "duration";

  try {
    for (;;) {
      ticks += 1;
      let result: TickResult | undefined;
      try {
        result = await tick(config, shiftDate, new Date(now()), () => now());
        if (result.status === "ran") ran += 1;
        else if (result.status === "idle") idle += 1;
        else errors += 1;
      } catch (error) {
        errors += 1;
        logger.event("shift.tick.failed", { error: error instanceof Error ? error.message : String(error) });
      }
      if (signal) {
        reason = "signal";
        break;
      }
      const remaining = stopAt - now();
      if (remaining <= 0) {
        reason = "duration";
        break;
      }
      await sleep(Math.min(pollMs, remaining));
      if (signal) {
        reason = "signal";
        break;
      }
    }
  } finally {
    if (options.handleSignals) {
      signalTarget.off("SIGINT", onSigint);
      signalTarget.off("SIGTERM", onSigterm);
    }
  }

  const endedMs = now();
  const summary: ShiftSummary = {
    startedAt,
    endedAt: new Date(endedMs).toISOString(),
    durationMs: Math.max(0, endedMs - startedMs),
    ticks,
    ran,
    idle,
    errors,
    reason,
    signal
  };
  logger.event("shift.stop", { date: shiftDate, ...summary });
  return summary;
}
