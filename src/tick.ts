import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.js";
import { createRunLogger, nightDate } from "./logger.js";
import { runNight, type NightOutcome } from "./night.js";
import { lockPath, readJson, writeJsonAtomic } from "./state.js";

/**
 * The schedule file is intentionally plain JSON and secret-free. It is the small piece of state
 * the durable tick loop reads and advances; the heavy state lives in .omega/nights/<date>/.
 */
export interface NightSchedule {
  scheduleId: string;
  taskId: string;
  cadence: "interval";
  intervalMs: number;
  lastRunAt: string | null;
  /** Set while a night is in progress; lets a resumed run cross UTC midnight without losing its date. */
  activeDate: string | null;
  lastDate: string | null;
  updatedAt: string;
}

export function schedulePath(config: Config): string {
  return join(config.repoRoot, "nightly.schedule.json");
}

export function defaultSchedule(config?: Pick<Config, "intervalMs">): NightSchedule {
  return {
    scheduleId: "nightshift-nightly",
    taskId: "fix-sonar-issues",
    cadence: "interval",
    intervalMs: config?.intervalMs ?? 15 * 60_000,
    lastRunAt: null,
    activeDate: null,
    lastDate: null,
    updatedAt: new Date(0).toISOString()
  };
}

export function readSchedule(config: Config): NightSchedule {
  const stored = readJson<Partial<NightSchedule>>(schedulePath(config));
  const base = defaultSchedule(config);
  if (!stored) return base;
  const intervalMs = Number(stored.intervalMs ?? base.intervalMs);
  return {
    ...base,
    ...stored,
    cadence: "interval",
    intervalMs: Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : base.intervalMs,
    updatedAt: stored.updatedAt ?? base.updatedAt
  };
}

/** When the next tick is due, or null when it is due right now. */
export function nextDueAt(schedule: NightSchedule, now: Date): Date | null {
  if (schedule.activeDate) return null;
  if (!schedule.lastRunAt) return null;
  const last = Date.parse(schedule.lastRunAt);
  if (!Number.isFinite(last)) return null;
  const due = last + schedule.intervalMs;
  return now.getTime() >= due ? null : new Date(due);
}

export interface TickResult {
  status: "ran" | "idle" | "error";
  date: string;
  message: string;
  dueAt?: string;
  nextRunAt?: string;
  outcome?: NightOutcome;
  error?: string;
}

function summarizeOutcome(outcome: NightOutcome): string {
  return `${outcome.results.length} processed, ${outcome.report.fixed} fixed with PRs, ${outcome.report.needsAttention} need attention`;
}

/**
 * One durable tick. Safe to call from cron or the shift supervisor as often as you like:
 * - not due -> writes a timestamped heartbeat and exits;
 * - due -> marks the night active, runs/resumes the crew, then advances lastRunAt on success;
 * - crash mid-night -> activeDate and per-issue checkpoints let the next tick resume cleanly.
 */
export async function tick(
  config: Config,
  date?: string,
  now = new Date(),
  clock: () => number = () => Date.now()
): Promise<TickResult> {
  const schedule = readSchedule(config);
  const nowIso = now.toISOString();
  const logDate = schedule.activeDate ?? date ?? nightDate(now);
  // Every line written during this tick carries the tick's ISO time, so a call can be tied back
  // to the heartbeat/tick that triggered it.
  const logger = createRunLogger(config.runsDir, logDate).child({ tickAt: nowIso });
  const lockHeld = existsSync(lockPath(config));
  const dueAt = nextDueAt(schedule, now);

  if (dueAt) {
    const nextRunAt = dueAt.toISOString();
    logger.event("tick.idle", {
      scheduleId: schedule.scheduleId,
      lastRunAt: schedule.lastRunAt,
      nextRunAt,
      intervalMs: schedule.intervalMs,
      lockHeld
    });
    return {
      status: "idle",
      date: schedule.lastDate ?? date ?? nightDate(now),
      message: `not due (next run at ${nextRunAt})`,
      nextRunAt
    };
  }

  const targetDate = schedule.activeDate ?? date ?? nightDate(now);
  const wasActive = Boolean(schedule.activeDate);
  const nextSchedule: NightSchedule = {
    ...schedule,
    activeDate: targetDate,
    updatedAt: nowIso
  };
  writeJsonAtomic(schedulePath(config), nextSchedule);
  logger.event("tick.due", {
    scheduleId: schedule.scheduleId,
    date: targetDate,
    resumed: wasActive,
    lockHeld,
    lastRunAt: schedule.lastRunAt
  });

  try {
    const outcome = await runNight(config, targetDate, now, logger);
    // Use the same clock the caller used for `now` so a shift with an injected clock stays
    // deterministic even when the tick takes real time (and production still advances from the
    // actual completion time).
    const finishedAt = new Date(Math.max(now.getTime(), clock())).toISOString();
    const completed: NightSchedule = {
      ...nextSchedule,
      lastRunAt: finishedAt,
      lastDate: targetDate,
      activeDate: null,
      updatedAt: finishedAt
    };
    writeJsonAtomic(schedulePath(config), completed);
    const message = summarizeOutcome(outcome);
    logger.event("tick.done", {
      scheduleId: schedule.scheduleId,
      date: targetDate,
      fixed: outcome.report.fixed,
      needsAttention: outcome.report.needsAttention,
      nextRunAt: new Date(Date.parse(finishedAt) + schedule.intervalMs).toISOString()
    });
    return { status: "ran", date: targetDate, message, outcome };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.event("tick.error", { scheduleId: schedule.scheduleId, date: targetDate, error: message });
    return { status: "error", date: targetDate, message, error: message };
  }
}
