import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Append-only JSONL run log. Every line has an ISO timestamp, a kind and a payload.
 * This file is the evidence that the crew worked unattended: one file per UTC day.
 */
export interface RunLogger {
  readonly path: string;
  event(kind: string, data?: Record<string, unknown>): void;
}

export function createRunLogger(runsDir: string, date = new Date()): RunLogger {
  mkdirSync(runsDir, { recursive: true });
  const day = date.toISOString().slice(0, 10);
  const path = join(runsDir, `${day}.jsonl`);
  return {
    path,
    event(kind, data = {}) {
      const line = JSON.stringify({ at: new Date().toISOString(), kind, ...data });
      appendFileSync(path, `${line}\n`);
    }
  };
}

export function utcDay(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

/** The UTC day label for tonight's Night Shift run. */
export function nightDate(date = new Date()): string {
  return utcDay(date);
}
