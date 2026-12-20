import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunLogger, nightDate, utcDay } from "./logger.js";
import { tempDir } from "./test-utils.js";

describe("run logger", () => {
  it("appends one JSON object per line to runs/<UTC day>.jsonl", () => {
    const dir = tempDir();
    const at = new Date("2026-12-19T01:02:03.000Z");
    const logger = createRunLogger(dir, at);
    logger.event("shift.start", { mock: true });
    logger.event("issue.start", { issueKey: "issue-1" });
    logger.event("plain.event");

    expect(logger.path).toBe(join(dir, "2026-12-19.jsonl"));
    const lines = readFileSync(logger.path, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({ kind: "shift.start", mock: true });
    expect(lines[1]).toMatchObject({ kind: "issue.start", issueKey: "issue-1" });
    expect(lines[2]).toMatchObject({ kind: "plain.event" });
    for (const line of lines) expect(typeof line.at).toBe("string");
  });

  it("appends across calls instead of overwriting", () => {
    const dir = tempDir();
    createRunLogger(dir, new Date("2026-12-19T01:00:00Z")).event("a");
    createRunLogger(dir, new Date("2026-12-19T02:00:00Z")).event("b");
    const lines = readFileSync(join(dir, "2026-12-19.jsonl"), "utf8").trim().split("\n");
    expect(lines).toHaveLength(2);
  });
});

describe("log context and date labels", () => {
  it("accepts a day label and adds child context to every line", () => {
    const dir = tempDir();
    const logger = createRunLogger(dir, "2026-12-21").child({ tickAt: "2026-12-20T19:00:00.000Z" });
    logger.event("issue.start", { issueKey: "k" });
    const line = JSON.parse(readFileSync(logger.path, "utf8").trim()) as Record<string, unknown>;
    expect(logger.path).toBe(join(dir, "2026-12-21.jsonl"));
    expect(line).toMatchObject({ kind: "issue.start", issueKey: "k", tickAt: "2026-12-20T19:00:00.000Z" });
  });
});

describe("date labels", () => {
  it("uses the UTC calendar day", () => {
    const lateEveningIst = new Date("2026-12-18T20:30:00.000Z");
    expect(utcDay(lateEveningIst)).toBe("2026-12-18");
    expect(nightDate(lateEveningIst)).toBe("2026-12-18");
  });
});
