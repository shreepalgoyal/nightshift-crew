import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Append-only JSONL run log. Every line has an ISO timestamp, a kind and a payload.
 * This file is the evidence that the crew worked unattended: one file per UTC day.
 */
export interface RunLogger {
  readonly path: string;
  event(kind: string, data?: Record<string, unknown>): void;
  /** Return a logger that adds fixed context fields (for example the tick time) to every line. */
  child(context: Record<string, unknown>): RunLogger;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function createRunLogger(runsDir: string, date: Date | string = new Date()): RunLogger {
  mkdirSync(runsDir, { recursive: true });
  const day = typeof date === "string" ? (ISO_DAY.test(date) ? date : new Date(date).toISOString().slice(0, 10)) : date.toISOString().slice(0, 10);
  const path = join(runsDir, `${day}.jsonl`);
  const make = (context: Record<string, unknown>): RunLogger => ({
    path,
    event(kind, data = {}) {
      const line = JSON.stringify({ at: new Date().toISOString(), kind, ...context, ...data });
      appendFileSync(path, `${line}\n`);
    },
    child(extra) {
      return make({ ...context, ...extra });
    }
  });
  return make({});
}

export function utcDay(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

/** The UTC day label for tonight's Night Shift run. */
export function nightDate(date = new Date()): string {
  return utcDay(date);
}
