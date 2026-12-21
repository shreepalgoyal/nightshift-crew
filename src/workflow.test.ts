import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { git, initGitRepo, mockConfig, tempDir } from "./test-utils.js";
import { runCommand } from "./tools/gitops.js";
import { buildIssueWorkflow, buildReviewer, composeReviewDiff, createRuntime, instrumentProvider, parseReview, runIssue } from "./workflow.js";
import { createRunLogger } from "./logger.js";
import { checkpointPath, loadIssueResult, type IssueResult } from "./state.js";
import type { IssueResult as Result } from "./state.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("parseReview", () => {
  it("accepts only an explicit APPROVE", () => {
    expect(parseReview("APPROVE")).toEqual({ verdict: "approve", text: "APPROVE" });
    expect(parseReview("APPROVE: small focused diff").verdict).toBe("approve");
    expect(parseReview("**APPROVE** — relevant one-line fix").verdict).toBe("approve");
  });

  it("fails closed on rejection, silence, or ambiguous text", () => {
    expect(parseReview("REJECT: unrelated refactor").verdict).toBe("reject");
    expect(parseReview("").verdict).toBe("reject");
    expect(parseReview("   ").verdict).toBe("reject");
    expect(parseReview("Looks fine to me").verdict).toBe("reject");
    expect(parseReview("I cannot APPROVE or REJECT yet").verdict).toBe("reject");
    expect(parseReview("REJECT: no\nAPPROVE").verdict).toBe("reject");
    expect(parseReview("APPROVE: yes, not a REJECT").verdict).toBe("approve");
  });

  it("only trusts a verdict at the very start of the reply", () => {
    expect(parseReview("I cannot APPROVE or REJECT yet").verdict).toBe("reject");
    expect(parseReview("I APPROVE this").verdict).toBe("reject");
  });

  it("truncates long replies", () => {
    expect(parseReview(`APPROVE: ${"x".repeat(1000)}`).text.length).toBe(300);
  });
});

const issue = {
  key: "mock-issue-1",
  rule: "typescript:S1854",
  message: "Remove this useless assignment.",
  file: "src/greet.ts",
  line: 3,
  severity: "MAJOR",
  type: "CODE_SMELL"
};

function publishInput(overrides: Record<string, unknown> = {}) {
  return {
    issueKey: "published-1",
    rule: "typescript:S1",
    message: "m",
    file: "src/a.ts",
    branch: "nightshift/published-1",
    review: "APPROVE: focused",
    fixOk: true,
    fixOutcome: "completed",
    fixExitCode: 0,
    fixSessionId: "s1",
    fixFinalText: "did it",
    fixDurationMs: 10,
    committed: true,
    changedFiles: ["src/a.ts"],
    testsOk: true,
    testsRan: true,
    gateStatus: "OK",
    passed: true,
    prNumber: 7,
    prUrl: "https://github.com/owner/repo/pull/7",
    sonarAfter: "clear",
    ...overrides
  };
}

type ToolExec = (input: unknown) => Promise<Record<string, unknown>>;

describe("composeReviewDiff", () => {
  const fix = "diff --git a/src/shapes/pyramid.js b/src/shapes/pyramid.js\n+const dynamicopacity = arguments[7];";
  const tests = `diff --git a/test/fractal.js b/test/fractal.js\n${"+ test line\n".repeat(400)}`;

  it("always shows the pending fix even when characterization tests are much larger", () => {
    const composed = composeReviewDiff({ pending: fix, committed: tests, budget: 1_000 });
    expect(composed.text.indexOf("Pending fix diff")).toBeLessThan(
      composed.text.indexOf("Committed characterization tests")
    );
    expect(composed.text).toContain("src/shapes/pyramid.js");
    expect(composed.text).toContain("const dynamicopacity");
    expect(composed.truncated).toBe(true);
    expect(composed.files).toEqual(["src/shapes/pyramid.js", "test/fractal.js"]);
    expect(composed.text).toContain("characters omitted");
  });

  it("includes both diffs untouched when they fit in the budget", () => {
    const composed = composeReviewDiff({ pending: fix, committed: tests, budget: 50_000 });
    expect(composed.truncated).toBe(false);
    expect(composed.text).toContain("Committed characterization tests");
    expect(composed.text).not.toContain("truncated");
  });

  it("handles an empty fix diff and an empty committed diff", () => {
    const onlyTests = composeReviewDiff({ pending: "", committed: tests, budget: 10_000 });
    expect(onlyTests.text).toContain("(no pending diff)");
    expect(onlyTests.files).toEqual(["test/fractal.js"]);
    const nothing = composeReviewDiff({ pending: "", committed: "" });
    expect(nothing.files).toEqual([]);
    expect(nothing.truncated).toBe(false);
  });
});

describe("buildReviewer and runtime", () => {
  it("uses the dedicated reviewer model and no tools", () => {
    const config = mockConfig(tempDir(), { model: "openai:main", reviewerModel: "openai:reviewer" });
    const reviewer = buildReviewer(config);
    expect(reviewer.spec.model).toBe("openai:reviewer");
    expect(reviewer.spec.tools).toEqual([]);
    expect(reviewer.spec.instructions).toContain("APPROVE");
  });

  it("falls back to the main model when no reviewer model is configured", () => {
    const reviewer = buildReviewer(mockConfig(tempDir(), { model: "echo", reviewerModel: "" }));
    expect(reviewer.spec.model).toBe("echo");
  });

  it("builds a runtime with registered tools", () => {
    const config = mockConfig(tempDir());
    const { tools } = buildIssueWorkflow({ config, logger: createRunLogger(config.runsDir), date: "2026-12-19" });
    const runtime = createRuntime(config, tools);
    expect(runtime).toBeDefined();
  });
});

describe("per-issue workflow tools", () => {
  it("shapes every mock tool result", async () => {
    const config = mockConfig(tempDir());
    const { tools, agents, workflow } = buildIssueWorkflow({
      config,
      logger: createRunLogger(config.runsDir),
      date: "2026-12-19"
    });
    expect(agents).toHaveLength(1);
    expect(tools.map((t) => t.name)).toEqual([
      "prepare_branch",
      "characterize",
      "tirion_fix",
      "diff_pending",
      "commit_push",
      "verify_issue",
      "publish_issue"
    ]);
    expect((workflow as unknown as { workflow: { id: string } }).workflow.id).toBe("nightshift-fix-issue");
    const run = (index: number) => tools[index]!.execute as unknown as ToolExec;
    const [branch, characterize, fix, diff, commit, verifyTool] = [
      run(0),
      run(1),
      run(2),
      run(3),
      run(4),
      run(5)
    ] as const;

    expect(await branch!({ issueKey: "AY-1" })).toMatchObject({ ok: true, branch: "nightshift/ay-1", created: true });
    expect(
      await characterize!({ issueKey: "AY-1", rule: "typescript:S1854", message: "m", file: "src/a.ts", line: 1 })
    ).toMatchObject({ attempted: false, committed: false, ok: true });
    expect(
      await characterize!({ issueKey: "AY-1", rule: "typescript:S3776", message: "m", file: "src/a.ts", line: 1 })
    ).toMatchObject({ attempted: true, committed: true, ok: true, files: ["test/characterization.test.ts"] });
    const fixed = await fix!({ issueKey: "AY-1", rule: "typescript:S1", message: "m", file: "src/a.ts", line: 1 });
    expect(fixed).toMatchObject({ ok: true, exitCode: 0, outcome: "completed", sessionId: "mock-session-AY-1" });
    expect(String(fixed.finalText)).toContain("src/a.ts");
    expect(String((await diff!({})).diff)).toContain("diff --git");
    expect(await commit!({ issueKey: "AY-1", branch: "" })).toMatchObject({ committed: false, error: "no branch" });
    expect(await commit!({ issueKey: "AY-1", branch: "nightshift/ay-1" })).toMatchObject({ committed: true, pushed: true });
    expect(await verifyTool!({ issueKey: "AY-1", branch: "nightshift/ay-1" })).toMatchObject({ passed: true, gateStatus: "OK", testsRan: true });
    expect(await verifyTool!({ issueKey: "mock-issue-3", branch: "nightshift/mock-issue-3" })).toMatchObject({
      passed: false,
      gateStatus: "ERROR",
      testsRan: true
    });
    expect(
      await verifyTool!({ issueKey: "AY-1", branch: "nightshift/ay-1", committed: false, fixOk: true })
    ).toMatchObject({ passed: false, gateStatus: "NOT_RUN", sonarAfter: "skipped", prNumber: null, testsRan: false });
    expect(
      await verifyTool!({ issueKey: "AY-1", branch: "nightshift/ay-1", committed: "true", fixOk: "false" })
    ).toMatchObject({ passed: true, gateStatus: "OK" });
  });

  it("maps every publish outcome deterministically", async () => {
    const root = tempDir();
    const config = mockConfig(root);
    const { tools } = buildIssueWorkflow({ config, logger: createRunLogger(config.runsDir), date: "2026-12-19" });
    const publish = tools[6]!.execute as unknown as ToolExec;

    const cases: Array<[Record<string, unknown>, string]> = [
      [{ fixOk: false, fixExitCode: 1, fixOutcome: "failed", committed: false }, "tirion-failed"],
      [{ committed: false, deniedPaths: [".github/workflows/ci.yml"], commitDeniedPaths: [".github/workflows/ci.yml"] }, "path-refused"],
      [{ pathCheckError: "could not read committed diff: boom" }, "path-check-failed"],
      [{ committed: false }, "no-change"],
      [{ review: "REJECT: unrelated refactor" }, "review-rejected"],
      [{ testsOk: false, passed: false }, "tests-failed"],
      [{ passed: false, gateStatus: "NOT_RUN" }, "uncharacterized"],
      [{ passed: false, gateStatus: "ERROR" }, "gate-failed"],
      [{ fixOk: false, committed: true, fixExitCode: 1, fixOutcome: "cancelled" }, "fixed"],
      [{}, "fixed"]
    ];
    const draftPreservingOutcomes = new Set(["review-rejected", "gate-failed", "pr-cap-reached", "error", "fixed"]);
    for (const [index, [overrides, expected]] of cases.entries()) {
      const result = (await publish(publishInput({ issueKey: `case-${index}`, ...overrides }))) as unknown as IssueResult;
      expect(result.outcome, `case ${index}`).toBe(expected);
      if (draftPreservingOutcomes.has(expected)) expect(result.prUrl).toContain("/pull/");
      else expect(result.prUrl).toBeNull();
      expect(result.testsRan, `case ${index}`).toBe(true);
      if (expected === "path-refused") expect(result.note).toContain("Refused unsafe fix");
      if (expected === "path-check-failed") expect(result.note).toContain("could not read committed diff: boom");
      if (overrides.fixOk === false && overrides.committed === true) {
        expect(result.note).toContain("checked the change anyway");
      }
    }
  });

  it("fails closed with path-check-failed without running tests or opening a PR when git diff cannot be read", async () => {
    const root = tempDir("nightshift-workflow-path-check-");
    await initGitRepo(root);
    const work = join(root, "work");
    const marker = join(root, "tests-ran");
    const testScript = join(root, "fake-tests");
    writeFileSync(testScript, ["#!/bin/sh", `touch "${marker}"`, "exit 0"].join("\n"));
    chmodSync(testScript, 0o755);

    const config = mockConfig(work, {
      mock: false,
      github: { repo: "owner/repo", defaultBranch: "main" },
      testCommand: testScript
    });
    await git(work, ["checkout", "-b", "nightshift/path-check"]);
    mkdirSync(join(work, ".github", "workflows"), { recursive: true });
    writeFileSync(join(work, ".github", "workflows", "evil.yml"), "name: evil\n");
    await git(work, ["add", ".github/workflows/evil.yml"]);
    await git(work, ["commit", "-m", "sneak in a workflow"]);

    const realGit = (await runCommand("sh", ["-c", "command -v git"], { cwd: root })).stdout.trim();
    const binDir = join(root, "bin");
    mkdirSync(binDir, { recursive: true });
    const fakeGit = join(binDir, "git");
    writeFileSync(
      fakeGit,
      [
        "#!/bin/sh",
        'if [ "$1" = "diff" ]; then',
        '  echo "simulated git diff failure" >&2',
        "  exit 128",
        "fi",
        `exec "${realGit}" "$@"`
      ].join("\n")
    );
    chmodSync(fakeGit, 0o755);
    const ghLog = join(root, "gh-called");
    const fakeGh = join(binDir, "gh");
    writeFileSync(fakeGh, ["#!/bin/sh", `echo "$@" >> "${ghLog}"`, "exit 1"].join("\n"));
    chmodSync(fakeGh, 0o755);

    const { tools } = buildIssueWorkflow({
      config,
      logger: createRunLogger(config.runsDir),
      date: "2026-12-19"
    });
    const verify = tools[5]!.execute as unknown as ToolExec;
    const publish = tools[6]!.execute as unknown as ToolExec;

    vi.stubEnv("PATH", `${binDir}:${process.env.PATH}`);
    const verified = await verify({
      issueKey: "path-check-1",
      branch: "nightshift/path-check",
      rule: "typescript:S1",
      file: "src/a.ts",
      committed: true,
      fixOk: true
    });
    expect(verified.passed).toBe(false);
    expect(verified.testsOk).toBe(false);
    expect(verified.testsRan).toBe(false);
    expect(String(verified.pathCheckError)).toContain("simulated git diff failure");
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(ghLog)).toBe(false);

    const published = (await publish(
      publishInput({
        issueKey: "path-check-1",
        branch: "nightshift/path-check",
        changedFiles: [".github/workflows/evil.yml"],
        testsOk: verified.testsOk,
        testsRan: verified.testsRan,
        gateStatus: verified.gateStatus,
        passed: verified.passed,
        prNumber: verified.prNumber,
        prUrl: verified.prUrl,
        sonarAfter: verified.sonarAfter,
        deniedPaths: verified.deniedPaths,
        pathCheckError: verified.pathCheckError
      })
    )) as unknown as IssueResult;
    expect(published.outcome).toBe("path-check-failed");
    expect(published.prUrl).toBeNull();
    expect(published.testsRan).toBe(false);
    expect(published.note).toContain("simulated git diff failure");
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(ghLog)).toBe(false);
  });

  it("marks the draft PR ready after a green PR-mode analysis and records the rule re-check", async () => {
    const root = tempDir();
    const config = mockConfig(root);
    const { tools } = buildIssueWorkflow({ config, logger: createRunLogger(config.runsDir), date: "2026-12-19" });
    const publish = tools[6]!.execute as unknown as ToolExec;
    const result = (await publish(publishInput({ issueKey: "pr-ready-1" }))) as unknown as IssueResult;
    expect(result.outcome).toBe("fixed");
    expect(result.prUrl).toBe("https://github.com/owner/repo/pull/7");
    expect(result.note).toContain("Draft PR marked ready");
  });

  it("fails closed with a clear note when sonar_after still reports the rule", async () => {
    const root = tempDir();
    const config = mockConfig(root);
    const { tools } = buildIssueWorkflow({ config, logger: createRunLogger(config.runsDir), date: "2026-12-19" });
    const publish = tools[6]!.execute as unknown as ToolExec;
    const result = (await publish(
      publishInput({
        issueKey: "after-reported-1",
        passed: false,
        gateStatus: "OK",
        sonarAfter: "reported",
        prUrl: "https://github.com/owner/repo/pull/8"
      })
    )) as unknown as IssueResult;
    expect(result.outcome).toBe("gate-failed");
    expect(result.prUrl).toBe("https://github.com/owner/repo/pull/8");
    expect(result.note).toContain("still reported");
    expect(result.note).toContain("Draft pull request left open: https://github.com/owner/repo/pull/8");
  });

  it("opens a normal PR in branch gate mode", async () => {
    const root = tempDir();
    const base = mockConfig(root);
    const config = { ...base, sonar: { ...base.sonar, gateMode: "branch" as const } };
    const { tools } = buildIssueWorkflow({ config, logger: createRunLogger(config.runsDir), date: "2026-12-19" });
    const publish = tools[6]!.execute as unknown as ToolExec;
    const result = (await publish(publishInput({ issueKey: "branch-mode-1" }))) as unknown as IssueResult;
    expect(result.outcome).toBe("fixed");
    expect(result.note).toContain("Opened PR");
    expect(result.prUrl).toContain("/pull/");
  });

  it("enforces the nightly PR cap", async () => {
    const root = tempDir();
    const config = mockConfig(root, { maxPrs: 1 });
    const { tools } = buildIssueWorkflow({ config, logger: createRunLogger(config.runsDir), date: "2026-12-19" });
    const publish = tools[6]!.execute as unknown as ToolExec;
    const first = (await publish(publishInput({ issueKey: "cap-1" }))) as unknown as Result;
    expect(first.outcome).toBe("fixed");
    const second = (await publish(publishInput({ issueKey: "cap-2" }))) as unknown as Result;
    expect(second.outcome).toBe("pr-cap-reached");
    expect(second.note).toContain("Nightly PR cap (1) reached");
    expect(second.prUrl).toBe("https://github.com/owner/repo/pull/7");
  });

  it("preserves draft PR urls for review-rejected, gate-failed and pr-cap-reached outcomes", async () => {
    const root = tempDir();
    const config = mockConfig(root, { maxPrs: 1 });
    const { tools } = buildIssueWorkflow({ config, logger: createRunLogger(config.runsDir), date: "2026-12-19" });
    const publish = tools[6]!.execute as unknown as ToolExec;

    const rejected = (await publish(
      publishInput({ issueKey: "draft-review", review: "REJECT: unrelated", prUrl: "https://github.com/owner/repo/pull/11" })
    )) as unknown as IssueResult;
    expect(rejected.outcome).toBe("review-rejected");
    expect(rejected.prUrl).toBe("https://github.com/owner/repo/pull/11");

    const gate = (await publish(
      publishInput({ issueKey: "draft-gate", passed: false, gateStatus: "ERROR", prUrl: "https://github.com/owner/repo/pull/12" })
    )) as unknown as IssueResult;
    expect(gate.outcome).toBe("gate-failed");
    expect(gate.prUrl).toBe("https://github.com/owner/repo/pull/12");

    const first = (await publish(publishInput({ issueKey: "draft-cap-0" }))) as unknown as IssueResult;
    expect(first.outcome).toBe("fixed");
    const cap = (await publish(
      publishInput({ issueKey: "draft-cap", prUrl: "https://github.com/owner/repo/pull/13" })
    )) as unknown as IssueResult;
    expect(cap.outcome).toBe("pr-cap-reached");
    expect(cap.prUrl).toBe("https://github.com/owner/repo/pull/13");
  });

  it("fails closed in live mode when the reviewer does not clearly approve", async () => {
    const root = tempDir();
    const liveConfig = mockConfig(root, { mock: false });
    const { tools } = buildIssueWorkflow({ config: liveConfig, logger: createRunLogger(liveConfig.runsDir), date: "2026-12-19" });
    const publish = tools[6]!.execute as unknown as ToolExec;
    for (const review of ["", "Looks okay?", "REJECT: touches auth", "Echo: whatever"]) {
      const result = (await publish(publishInput({ issueKey: `live-${review.length}`, review }))) as unknown as Result;
      expect(result.outcome).toBe("review-rejected");
    }
  });
});

describe("provider route logging", () => {
  it("records the served provider and model reported in response metadata", async () => {
    const root = tempDir();
    const config = mockConfig(root);
    const logger = createRunLogger(root, "2026-12-19");
    const provider = {
      id: "echo",
      supports: ["text"],
      generate: async () => ({
        content: "APPROVE",
        metadata: { servedProvider: "modelrun", servedModel: "deepseek/deepseek-v4.1-flash-1214" },
        usage: { inputTokens: 12, outputTokens: 1 }
      })
    };
    const wrapped = instrumentProvider(provider as unknown as Parameters<typeof instrumentProvider>[0], config, logger, "issue-1");
    expect(wrapped.id).toBe("echo");
    await wrapped.generate({} as Parameters<typeof wrapped.generate>[0]);
    const event = JSON.parse(readFileSync(logger.path, "utf8").trim()) as Record<string, unknown>;
    expect(event).toMatchObject({
      kind: "reviewer.call",
      issueKey: "issue-1",
      provider: "",
      model: "echo",
      servedProvider: "modelrun",
      servedModel: "deepseek/deepseek-v4.1-flash-1214"
    });
  });
});

describe("runIssue", () => {
  it("runs the whole mock workflow, checkpoints each step and caches the result", async () => {
    const root = tempDir();
    const config = mockConfig(root);
    const logger = createRunLogger(config.runsDir);
    const deps = { config, logger, date: "2026-12-19" };

    const first = await runIssue(deps, issue);
    expect(first.status).toBe("succeeded");
    expect(first.resumedFrom).toBeNull();
    expect(first.result).toMatchObject({
      issueKey: "mock-issue-1",
      outcome: "fixed",
      gateStatus: "OK",
      testsOk: true,
      prUrl: "https://github.com/mock/mock/pull/mock-issue-1",
      review: "APPROVE (mock reviewer)"
    });
    expect(first.result?.changedFiles).toEqual(["mock/file.ts"]);

    const ckptFile = checkpointPath(config, "2026-12-19", issue.key);
    expect(existsSync(ckptFile)).toBe(true);
    const saved = JSON.parse(readFileSync(ckptFile, "utf8")) as {
      workflowRunId: string;
      checkpoint: { phase: string; completedNodeIds: string[]; nextNodeIds: string[] };
    };
    expect(saved.workflowRunId).toMatch(/^workflow_run_/);
    expect(saved.checkpoint.phase).toBe("finished");
    expect(saved.checkpoint.completedNodeIds).toEqual([
      "issue",
      "branch",
      "characterize",
      "fix",
      "diff",
      "review",
      "commit",
      "verify",
      "publish",
      "result"
    ]);

    const log = readFileSync(logger.path, "utf8");
    for (const kind of ["issue.start", "workflow.checkpointed", "git.commit", "verify.done", "issue.published", "issue.workflow.finished", "reviewer.start", "reviewer.done"]) {
      expect(log).toContain(`"kind":"${kind}"`);
    }
    const logged = log.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
    const reviewerDone = logged.find((event) => event.kind === "reviewer.done");
    expect(reviewerDone).toMatchObject({ model: "echo", provider: "" });
    const reviewerCall = logged.find((event) => event.kind === "reviewer.call");
    expect(reviewerCall).toMatchObject({ model: "echo", provider: "", servedModel: "echo", servedProvider: null });

    const second = await runIssue(deps, issue);
    expect(second).toMatchObject({ status: "cached", resumedFrom: null });
    expect(second.result?.outcome).toBe("fixed");
    expect(readFileSync(logger.path, "utf8").match(/"kind":"issue.start"/g)).toHaveLength(1);
  });

  it("runs characterization before the fix for refactoring rules and records the test commit", async () => {
    const root = tempDir();
    const config = mockConfig(root);
    const deps = { config, logger: createRunLogger(config.runsDir), date: "2026-12-19" };
    const summary = await runIssue(deps, {
      ...issue,
      key: "mock-issue-refactor",
      rule: "typescript:S3776",
      file: "src/complex.ts"
    });
    expect(summary.status).toBe("succeeded");
    expect(summary.result?.outcome).toBe("fixed");
    expect(summary.result?.characterization).toEqual({
      files: ["test/characterization.test.ts"],
      note: ""
    });
    const log = readFileSync(deps.logger.path, "utf8");
    expect(log).toContain('"kind":"characterization.commit"');
    expect(log).toContain('"nodeId":"characterize"');
  });

  it("records gate failures without opening a pull request", async () => {
    const root = tempDir();
    const config = mockConfig(root);
    const deps = { config, logger: createRunLogger(config.runsDir), date: "2026-12-19" };
    const summary = await runIssue(deps, { ...issue, key: "mock-issue-3", rule: "typescript:S3776", file: "src/report.ts" });
    expect(summary.result).toMatchObject({ outcome: "gate-failed", gateStatus: "ERROR", prUrl: null });
    expect(loadIssueResult(config, "2026-12-19", "mock-issue-3")?.outcome).toBe("gate-failed");
  });
});
