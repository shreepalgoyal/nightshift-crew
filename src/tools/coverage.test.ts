import { describe, expect, it } from "vitest";
import { changedLines, evaluateCoverageGuard, parseLcov } from "./coverage.js";

function lcovFor(entries: Array<{ file: string; lines: Array<[number, number]> }>): string {
  return entries
    .map((entry) => {
      const da = entry.lines.map(([line, hits]) => `DA:${line},${hits}`).join("\n");
      return `SF:${entry.file}\n${da}\nend_of_record`;
    })
    .join("\n");
}

function diffFor(file: string, hunks: string[]): string {
  return [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    ...hunks
  ].join("\n");
}

describe("parseLcov", () => {
  it("parses SF and DA records and normalizes paths", () => {
    const parsed = parseLcov(
      ["SF:.\\src\\a.ts", "DA:1,2", "DA:3,0", "end_of_record", "SF:./src/b.ts", "DA:7,1", "end_of_record"].join("\n")
    );
    expect(parsed.get("src/a.ts")?.get(1)).toBe(2);
    expect(parsed.get("src/a.ts")?.get(3)).toBe(0);
    expect(parsed.get("src/b.ts")?.get(7)).toBe(1);
  });
});

describe("changedLines", () => {
  it("collects new-file line numbers from unified diff hunks", () => {
    const diff = [
      diffFor("src/a.ts", ["@@ -2,0 +3,2 @@", "+const a = 1;", "+const b = 2;", "@@ -10,1 +12,0 @@"]),
      "diff --git a/src/new.ts b/src/new.ts",
      "--- /dev/null",
      "+++ b/src/new.ts",
      "@@ -0,0 +1,1 @@",
      "+export const x = 1;"
    ].join("\n");
    const changed = changedLines(diff);
    expect(changed.get("src/a.ts")).toEqual([3, 4]);
    expect(changed.get("src/new.ts")).toEqual([1]);
  });

  it("skips /dev/null deletions", () => {
    const diff = ["diff --git a/src/gone.ts b/src/gone.ts", "--- a/src/gone.ts", "+++ /dev/null", "@@ -1,2 +0,0 @@"].join("\n");
    expect(changedLines(diff).size).toBe(0);
  });
});

describe("evaluateCoverageGuard", () => {
  it("accepts when every instrumented changed line is covered", () => {
    const lcov = lcovFor([{ file: "src/a.ts", lines: [[3, 1], [4, 2], [5, 0]] }]);
    const diff = diffFor("src/a.ts", ["@@ -2,0 +3,2 @@"]);
    const result = evaluateCoverageGuard({ lcov, diff });
    expect(result.ok).toBe(true);
    expect(result.checked).toEqual(["src/a.ts"]);
    expect(result.uncovered).toEqual([]);
    expect(result.reason).toBe("every changed executable line is covered by tests");
  });

  it("rejects a changed line with zero hits and lists it", () => {
    const lcov = lcovFor([{ file: "src/a.ts", lines: [[3, 1], [4, 0]] }]);
    const diff = diffFor("src/a.ts", ["@@ -2,0 +3,2 @@"]);
    const result = evaluateCoverageGuard({ lcov, diff });
    expect(result.ok).toBe(false);
    expect(result.uncovered).toEqual([{ file: "src/a.ts", line: 4 }]);
    expect(result.reason).toBe("uncovered changed lines: src/a.ts:4");
  });

  it("caps the uncovered reason list at ten entries", () => {
    const lcov = lcovFor([{ file: "src/a.ts", lines: [[1, 0], [2, 0], [3, 0], [4, 0], [5, 0], [6, 0], [7, 0], [8, 0], [9, 0], [10, 0], [11, 0]] }]);
    const diff = diffFor("src/a.ts", ["@@ -0,0 +1,11 @@"]);
    const result = evaluateCoverageGuard({ lcov, diff });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("src/a.ts:10");
    expect(result.reason).not.toContain("src/a.ts:11");
    expect(result.reason.endsWith(", ...")).toBe(true);
  });

  it("accepts a diff touching only a test file as having nothing to exercise", () => {
    const lcov = lcovFor([{ file: "src/a.test.ts", lines: [[1, 1]] }]);
    const diff = diffFor("src/a.test.ts", ["@@ -0,0 +1,1 @@"]);
    const result = evaluateCoverageGuard({ lcov, diff });
    expect(result.ok).toBe(true);
    expect(result.checked).toEqual([]);
    expect(result.reason).toBe("no changed executable line to exercise (deletions or comments only)");
  });

  it("accepts a deletion-only production diff", () => {
    const lcov = lcovFor([{ file: "src/a.ts", lines: [[1, 1], [2, 1]] }]);
    const diff = diffFor("src/a.ts", ["@@ -3,2 +2,0 @@", "-const unused = 1;", "-const other = 2;"]);
    const result = evaluateCoverageGuard({ lcov, diff });
    expect(result.ok).toBe(true);
    expect(result.checked).toEqual([]);
    expect(result.uncovered).toEqual([]);
    expect(result.reason).toBe("no changed executable line to exercise (deletions or comments only)");
  });

  it("skips new test files even when they are not named *.test.*", () => {
    const lcov = lcovFor([{ file: "test/characterization.js", lines: [[1, 1], [2, 0]] }]);
    const diff = diffFor("test/characterization.js", ["@@ -0,0 +1,2 @@"]);
    const result = evaluateCoverageGuard({ lcov, diff });
    expect(result.ok).toBe(true);
    expect(result.checked).toEqual([]);
  });

  it("skips test-utils and non-source files", () => {
    const lcov = lcovFor([{ file: "src/test-utils.ts", lines: [[1, 1]] }]);
    const diff = [
      diffFor("src/test-utils.ts", ["@@ -0,0 +1,1 @@"]),
      diffFor("docs/README.md", ["@@ -0,0 +1,1 @@"])
    ].join("\n");
    const result = evaluateCoverageGuard({ lcov, diff });
    expect(result.ok).toBe(true);
    expect(result.checked).toEqual([]);
    expect(result.reason).toBe("no changed executable line to exercise (deletions or comments only)");
  });

  it("matches an absolute lcov path to a relative diff path by suffix", () => {
    const lcov = lcovFor([{ file: "/home/runner/work/repo/src/a.ts", lines: [[5, 1]] }]);
    const diff = diffFor("src/a.ts", ["@@ -4,0 +5,1 @@"]);
    const result = evaluateCoverageGuard({ lcov, diff });
    expect(result.ok).toBe(true);
    expect(result.checked).toEqual(["src/a.ts"]);
  });

  it("treats changed lines absent from lcov as non-executable", () => {
    const lcov = lcovFor([{ file: "src/a.ts", lines: [[3, 1]] }]);
    const diff = diffFor("src/a.ts", ["@@ -2,0 +3,2 @@"]);
    const result = evaluateCoverageGuard({ lcov, diff });
    expect(result.ok).toBe(true);
    expect(result.uncovered).toEqual([]);
  });
});
