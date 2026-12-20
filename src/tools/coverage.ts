/**
 * Coverage guard: refuse a fix whose tests never execute the changed production code.
 * Pure, deterministic functions over an lcov report and a `git diff --unified=0` output.
 */

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

/** Parse `SF:<path>` and `DA:<line>,<hits>` records into path -> line -> hit count. */
export function parseLcov(text: string): Map<string, Map<number, number>> {
  const result = new Map<string, Map<number, number>>();
  let current: Map<number, number> | null = null;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("SF:")) {
      const path = normalizePath(line.slice(3).trim());
      if (!path) {
        current = null;
        continue;
      }
      current = result.get(path) ?? new Map<number, number>();
      result.set(path, current);
      continue;
    }
    if (line.startsWith("DA:") && current) {
      const parts = line.slice(3).split(",");
      const lineNo = Number(parts[0]);
      const hits = Number(parts[1]);
      if (!Number.isFinite(lineNo) || !Number.isFinite(hits)) continue;
      current.set(lineNo, hits);
    }
  }

  return result;
}

/** Parse a unified diff and return new-file line numbers per changed file. */
export function changedLines(diffText: string): Map<string, number[]> {
  const result = new Map<string, number[]>();
  let current: string | null = null;

  for (const raw of diffText.split(/\r?\n/)) {
    if (raw.startsWith("+++ ")) {
      const target = raw.slice(4).trim();
      if (target === "/dev/null") {
        current = null;
        continue;
      }
      const withoutPrefix = target.startsWith("b/") ? target.slice(2) : target;
      const path = normalizePath(withoutPrefix);
      if (!path) {
        current = null;
        continue;
      }
      current = path;
      if (!result.has(current)) result.set(current, []);
      continue;
    }
    if (!current) continue;
    const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(raw);
    if (!match) continue;
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    if (!Number.isFinite(start) || !Number.isFinite(count) || count <= 0) continue;
    const lines = result.get(current)!;
    for (let i = 0; i < count; i += 1) lines.push(start + i);
  }

  return result;
}

const EXECUTABLE_EXTENSIONS = [".ts", ".tsx", ".js", ".mjs", ".cjs"];

function isExecutableSource(file: string): boolean {
  if (file.includes(".test.")) return false;
  if (/(^|\/)(test|tests|__tests__|spec)\//.test(file)) return false;
  if (file.endsWith("test-utils.ts")) return false;
  return EXECUTABLE_EXTENSIONS.some((ext) => file.endsWith(ext));
}

export interface CoverageGuardResult {
  ok: boolean;
  checked: string[];
  uncovered: Array<{ file: string; line: number }>;
  reason: string;
}

export function evaluateCoverageGuard(input: { lcov: string; diff: string }): CoverageGuardResult {
  const lcov = parseLcov(input.lcov);
  const changed = changedLines(input.diff);

  const checked: string[] = [];
  const uncovered: Array<{ file: string; line: number }> = [];

  for (const [file, lineNumbers] of changed) {
    if (!isExecutableSource(file)) continue;

    // Match by suffix: lcov paths are often absolute while the diff path is repo-relative.
    const instrumented = new Map<number, number>();
    for (const [sf, lines] of lcov) {
      if (!(sf === file || sf.endsWith(`/${file}`))) continue;
      for (const [lineNo, hits] of lines) {
        const existing = instrumented.get(lineNo);
        instrumented.set(lineNo, existing === undefined ? hits : Math.max(existing, hits));
      }
    }

    const uniqueLines = [...new Set(lineNumbers)].sort((a, b) => a - b);
    let anyInstrumented = false;
    for (const lineNo of uniqueLines) {
      if (!instrumented.has(lineNo)) continue;
      anyInstrumented = true;
      if (instrumented.get(lineNo) === 0) uncovered.push({ file, line: lineNo });
    }
    if (anyInstrumented) checked.push(file);
  }

  const ok = uncovered.length === 0;
  let reason: string;
  if (ok) {
    reason =
      checked.length > 0
        ? "every changed executable line is covered by tests"
        : "no changed executable line to exercise (deletions or comments only)";
  } else {
    const shown = uncovered.slice(0, 10).map((entry) => `${entry.file}:${entry.line}`);
    if (uncovered.length > 10) shown.push("...");
    reason = `uncovered changed lines: ${shown.join(", ")}`;
  }

  return { ok, checked, uncovered, reason };
}
