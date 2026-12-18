import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkpointPath,
  loadAllResults,
  loadIssueResult,
  lockPath,
  nightDir,
  planPath,
  readJson,
  reportPath,
  resultPath,
  safeKey,
  saveIssueResult,
  writeJsonAtomic,
  type IssueResult
} from "./state.js";
import { mockConfig, tempDir } from "./test-utils.js";

function result(issueKey: string, at: string, outcome: IssueResult["outcome"] = "fixed"): IssueResult {
  return {
    issueKey,
    rule: "typescript:S1",
    message: "msg",
    file: "src/a.ts",
    outcome,
    branch: `nightshift/${issueKey}`,
    changedFiles: ["src/a.ts"],
    testsOk: true,
    gateStatus: "OK",
    prUrl: null,
    review: "APPROVE",
    note: "",
    tirion: null,
    at
  };
}

describe("state paths", () => {
  const root = "/tmp/nightshift-state-test";
  const config = mockConfig(root);

  it("builds deterministic paths under stateDir and repoRoot", () => {
    expect(nightDir(config, "2026-12-19")).toBe(join(root, ".omega", "nights", "2026-12-19"));
    expect(planPath(config, "2026-12-19")).toBe(join(root, ".omega", "nights", "2026-12-19", "plan.json"));
    expect(checkpointPath(config, "2026-12-19", "abc:1")).toBe(
      join(root, ".omega", "nights", "2026-12-19", "checkpoints", "abc_1.json")
    );
    expect(resultPath(config, "2026-12-19", "abc:1")).toBe(
      join(root, ".omega", "nights", "2026-12-19", "results", "abc_1.json")
    );
    expect(reportPath(config)).toBe(join(root, "MORNING_REPORT.md"));
    expect(lockPath(config)).toBe(join(root, ".omega", "night.lock"));
  });

  it("sanitizes issue keys for filenames", () => {
    expect(safeKey("AYabc-123_x")).toBe("AYabc-123_x");
    expect(safeKey("../evil/key with spaces")).toBe("_evil_key_with_spaces");
  });
});

describe("atomic JSON helpers", () => {
  it("round-trips JSON and creates parent directories", () => {
    const dir = tempDir();
    const file = join(dir, "deep", "nested", "value.json");
    writeJsonAtomic(file, { hello: "world", count: 2 });
    expect(readJson<{ hello: string; count: number }>(file)).toEqual({ hello: "world", count: 2 });
  });

  it("returns undefined for missing or corrupt files", () => {
    const dir = tempDir();
    expect(readJson(join(dir, "missing.json"))).toBeUndefined();
    writeFileSync(join(dir, "bad.json"), "{not json");
    expect(readJson(join(dir, "bad.json"))).toBeUndefined();
  });
});

describe("issue results", () => {
  it("saves, loads and sorts results by time", () => {
    const dir = tempDir();
    const config = mockConfig(dir);
    saveIssueResult(config, "2026-12-19", result("issue-b", "2026-12-19T02:00:00.000Z"));
    saveIssueResult(config, "2026-12-19", result("issue-a", "2026-12-19T01:00:00.000Z", "no-change"));
    saveIssueResult(config, "2026-12-19", result("issue-c", "2026-12-19T03:00:00.000Z", "gate-failed"));

    expect(loadIssueResult(config, "2026-12-19", "issue-a")?.outcome).toBe("no-change");
    expect(loadIssueResult(config, "2026-12-19", "missing")).toBeUndefined();
    expect(loadAllResults(config, "2026-12-19").map((r) => r.issueKey)).toEqual(["issue-a", "issue-b", "issue-c"]);
    expect(loadAllResults(config, "2026-12-20")).toEqual([]);
  });

  it("ignores non-JSON files when listing results", () => {
    const dir = tempDir();
    const config = mockConfig(dir);
    saveIssueResult(config, "2026-12-19", result("issue-a", "2026-12-19T01:00:00.000Z"));
    writeJsonAtomic(join(nightDir(config, "2026-12-19"), "results", "notes.txt"), "ignore me");
    expect(loadAllResults(config, "2026-12-19")).toHaveLength(1);
  });
});
