import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Config } from "./config.js";
import { createRunLogger, type RunLogger } from "./logger.js";
import { git, initGitRepo, mockConfig, tempDir } from "./test-utils.js";
import { buildIssueWorkflow } from "./workflow.js";

type ToolExec = (input: unknown) => Promise<Record<string, unknown>>;

const PRODUCT_FILE = "src/feature.ts";
const PRODUCT_SOURCE = "export function feature(): number {\n  return 42;\n}\n";
const LCOV_PATH = "coverage/lcov.info";

/** Temp repo with a bare origin remote and a pushed main branch. */
async function setupRepo(): Promise<{ root: string; work: string }> {
  const root = tempDir("nightshift-guard-");
  await initGitRepo(root);
  return { root, work: join(root, "work") };
}

/** Add a fix branch commit that touches a production file. */
async function commitFeatureBranch(work: string): Promise<string> {
  const branch = "nightshift/guard-issue";
  await git(work, ["checkout", "-b", branch]);
  mkdirSync(dirname(join(work, PRODUCT_FILE)), { recursive: true });
  writeFileSync(join(work, PRODUCT_FILE), PRODUCT_SOURCE);
  await git(work, ["add", PRODUCT_FILE]);
  await git(work, ["commit", "-m", "fix(sonar): add feature"]);
  return branch;
}

function writeLcov(work: string, contents: string): void {
  const path = join(work, LCOV_PATH);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
}

/**
 * Live-mode config rooted at the temporary repo. `testCommand: "true"` makes runTests succeed
 * instantly, and the SonarQube host points at an unroutable loopback port so gate polling never
 * touches the internet.
 */
function liveConfig(work: string, overrides: Partial<Config> = {}): Config {
  return mockConfig(work, {
    mock: false,
    testCommand: "true",
    coverageGuard: true,
    lcovPath: LCOV_PATH,
    sonar: { hostUrl: "http://127.0.0.1:9", token: "test-token", projectKey: "test-project", organization: "" },
    github: { repo: "owner/repo", defaultBranch: "main" },
    gateTimeoutMs: 60,
    gateIntervalMs: 5,
    ...overrides
  });
}

function buildVerify(config: Config): { verify: ToolExec; logger: RunLogger } {
  const logger = createRunLogger(config.runsDir);
  const { tools } = buildIssueWorkflow({ config, logger, date: "2026-12-19" });
  const verifyTool = tools.find((definition) => definition.name === "verify_issue");
  if (!verifyTool) throw new Error("verify_issue tool not found");
  return { verify: verifyTool.execute as unknown as ToolExec, logger };
}

function logEvents(logger: RunLogger): Array<Record<string, unknown>> {
  return readFileSync(logger.path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("verify_issue coverage guard (live mode)", () => {
  it("fails closed when the lcov report is missing", async () => {
    const { work } = await setupRepo();
    const { verify, logger } = buildVerify(liveConfig(work));

    const result = await verify({ issueKey: "AY-1", branch: "nightshift/ay-1" });

    expect(result).toMatchObject({ passed: false, testsOk: true, gateStatus: "NOT_RUN" });
    expect(String(result.output)).toContain("coverage guard");
    expect(String(result.output)).toContain("no coverage report");
    expect(logEvents(logger).some((event) => event.kind === "verify.uncharacterized")).toBe(true);
  });

  it("fails when the branch diff cannot be read", async () => {
    const { work } = await setupRepo();
    writeLcov(work, "SF:src/feature.ts\nDA:1,1\nend_of_record\n");
    // Remove origin/main so `git diff origin/main..HEAD` exits non-zero.
    await git(work, ["update-ref", "-d", "refs/remotes/origin/main"]);
    const { verify, logger } = buildVerify(liveConfig(work));

    const result = await verify({ issueKey: "AY-2", branch: "nightshift/ay-2" });

    expect(result).toMatchObject({ passed: false, testsOk: true, gateStatus: "NOT_RUN" });
    expect(String(result.output)).toContain("could not read the branch diff");
    expect(logEvents(logger).some((event) => event.kind === "verify.uncharacterized")).toBe(true);
  });

  it("fails and names the uncovered changed lines when tests miss them", async () => {
    const { work } = await setupRepo();
    const branch = await commitFeatureBranch(work);
    writeLcov(work, ["SF:src/feature.ts", "DA:1,0", "DA:2,0", "DA:3,0", "end_of_record", ""].join("\n"));
    const { verify, logger } = buildVerify(liveConfig(work));

    const result = await verify({ issueKey: "AY-3", branch });

    expect(result).toMatchObject({ passed: false, testsOk: true, gateStatus: "NOT_RUN" });
    const output = String(result.output);
    expect(output).toContain("coverage guard");
    expect(output).toContain("src/feature.ts:1");
    const uncharacterized = logEvents(logger).find((event) => event.kind === "verify.uncharacterized");
    expect(uncharacterized).toBeDefined();
    expect(uncharacterized?.uncovered).toEqual([
      { file: "src/feature.ts", line: 1 },
      { file: "src/feature.ts", line: 2 },
      { file: "src/feature.ts", line: 3 }
    ]);
  });

  it("passes the guard when changed lines are covered, then reports the unreachable gate", async () => {
    const { work } = await setupRepo();
    const branch = await commitFeatureBranch(work);
    const absolute = join(work, PRODUCT_FILE);
    writeLcov(work, [`SF:${absolute}`, "DA:1,1", "DA:2,3", "DA:3,1", "end_of_record", ""].join("\n"));
    const { verify, logger } = buildVerify(liveConfig(work));

    const result = await verify({ issueKey: "AY-4", branch });

    expect(result).toMatchObject({ passed: false, testsOk: true });
    expect(result.gateStatus).toBe("NONE");
    expect(String(result.output)).not.toContain("coverage guard");
    expect(String(result.output)).toContain("tests passed; gate");
    expect(logEvents(logger).some((event) => event.kind === "verify.uncharacterized")).toBe(false);
  });

  it("skips the guard entirely when coverageGuard is false, without reading lcov", async () => {
    const { work } = await setupRepo();
    const config = liveConfig(work, { coverageGuard: false });
    // No lcov file exists: disabling the guard must bypass the missing-report failure.
    const { verify, logger } = buildVerify(config);

    const result = await verify({ issueKey: "AY-5", branch: "nightshift/ay-5" });

    expect(result).toMatchObject({ passed: false, testsOk: true });
    expect(result.gateStatus).toBe("NONE");
    expect(String(result.output)).not.toContain("coverage guard");
    expect(String(result.output)).toContain("tests passed; gate");
    expect(logEvents(logger).some((event) => event.kind === "verify.uncharacterized")).toBe(false);
  });
});
