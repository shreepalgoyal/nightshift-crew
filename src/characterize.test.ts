import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRunLogger } from "./logger.js";
import { buildIssueWorkflow } from "./workflow.js";
import { prepareBranch } from "./tools/gitops.js";
import { initGitRepo, mockConfig, tempDir } from "./test-utils.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

function writeFakeTirion(root: string): string {
  const script = join(root, "fake-tirion");
  writeFileSync(
    script,
    [
      "#!/bin/sh",
      'if [ "$1" = "doctor" ]; then',
      '  printf \'%s\\n\' \'{"schema":1,"command":"doctor.report","data":{"ok":true,"checks":[{"name":"sandbox","status":"ok","required_mode_supported":true}]}}\'',
      "  exit 0",
      "fi",
      'mode="$FAKE_TIRION_MODE"',
      'case "$mode" in',
      "  ok)",
      "    mkdir -p test",
      "    printf \"test('pins behavior', () => {});\\n\" > test/characterization.test.js",
      "    printf '%s\\n' '{\"final_text\":\"added characterization tests\",\"outcome\":\"completed\",\"session_id\":\"sess_char\"}'",
      "    exit 0",
      "    ;;",
      "  nontest)",
      "    mkdir -p src",
      "    printf 'module.exports = 1;\\n' > src/bad.js",
      "    printf '%s\\n' '{\"final_text\":\"oops touched source\",\"outcome\":\"completed\",\"session_id\":\"sess_bad\"}'",
      "    exit 0",
      "    ;;",
      "  nochange)",
      "    printf '%s\\n' '{\"final_text\":\"nothing\",\"outcome\":\"completed\",\"session_id\":\"sess_none\"}'",
      "    exit 0",
      "    ;;",
      "  fail)",
      "    printf '%s\\n' '{\"final_text\":\"provider error\",\"outcome\":\"failed\",\"session_id\":\"sess_fail\"}'",
      "    exit 1",
      "    ;;",
      "esac",
      "exit 2"
    ].join("\n")
  );
  chmodSync(script, 0o755);
  return script;
}

async function setupLive(testCommand = "true") {
  const root = tempDir("nightshift-char-live-");
  await initGitRepo(root);
  const work = join(root, "work");
  const tirionBin = writeFakeTirion(root);
  const config = mockConfig(work, {
    mock: false,
    github: { repo: "owner/repo", defaultBranch: "main" },
    testCommand,
    tirionBin,
    tirionRetries: 0
  });
  const logger = createRunLogger(config.runsDir);
  const { tools } = buildIssueWorkflow({ config, logger, date: "2026-12-20" });
  return { root, work, config, logger, tools };
}

type ToolExec = (input: unknown) => Promise<Record<string, unknown>>;

const issueInput = {
  issueKey: "AY:char",
  rule: "javascript:S3776",
  message: "Refactor this function to reduce its Cognitive Complexity.",
  file: "src/a.js",
  line: 10
};

describe("characterize tool in live mode", () => {
  it("runs Tirion on the baseline, commits tests separately, and reuses the commit on retry", async () => {
    vi.stubEnv("FAKE_TIRION_MODE", "ok");
    const { work, config, logger, tools } = await setupLive();
    const characterize = tools[1]!.execute as unknown as ToolExec;
    const diffTool = tools[3]!.execute as unknown as ToolExec;
    await prepareBranch(config, "AY:char");

    const first = await characterize(issueInput);
    expect(first).toMatchObject({
      attempted: true,
      ok: true,
      committed: true,
      files: ["test/characterization.test.js"]
    });
    expect(String(first.sha)).toMatch(/^[0-9a-f]+$/);
    expect(readFileSync(logger.path, "utf8")).toContain('"kind":"characterization.commit"');

    const retry = await characterize(issueInput);
    expect(retry).toMatchObject({
      attempted: true,
      ok: true,
      committed: true,
      files: ["test/characterization.test.js"],
      reason: "reused existing characterization commit"
    });
    expect(readFileSync(logger.path, "utf8")).toContain('"kind":"characterization.resume"');

    // The reviewer-facing diff shows the committed characterization tests and the pending fix.
    writeFileSync(join(work, "README.md"), "# test repo\n\nfixed line\n");
    const diff = await diffTool({});
    expect(String(diff.diff)).toContain("Committed characterization tests (first commit):");
    expect(String(diff.diff)).toContain("test/characterization.test.js");
    expect(String(diff.diff)).toContain("Pending fix diff:");
    expect(String(diff.diff)).toContain("README.md");
  });

  it("rejects non-test changes, empty output, failed runs, and failing baseline tests", async () => {
    const { work, config, tools } = await setupLive();
    const characterize = tools[1]!.execute as unknown as ToolExec;

    vi.stubEnv("FAKE_TIRION_MODE", "nontest");
    await prepareBranch(config, "AY:nontest");
    const nonTest = await characterize({ ...issueInput, issueKey: "AY:nontest" });
    expect(nonTest).toMatchObject({ attempted: true, ok: false, committed: false });
    expect(String(nonTest.reason)).toContain("characterization touched non-test files: src/bad.js");
    expect(existsSync(join(work, "src", "bad.js"))).toBe(false);

    vi.stubEnv("FAKE_TIRION_MODE", "nochange");
    await prepareBranch(config, "AY:nochange");
    const noChange = await characterize({ ...issueInput, issueKey: "AY:nochange" });
    expect(noChange).toMatchObject({ attempted: true, ok: false, committed: false });
    expect(noChange.reason).toBe("Tirion added no characterization tests");

    vi.stubEnv("FAKE_TIRION_MODE", "fail");
    await prepareBranch(config, "AY:fail");
    const failed = await characterize({ ...issueInput, issueKey: "AY:fail" });
    expect(failed).toMatchObject({ attempted: true, ok: false, committed: false });
    expect(String(failed.reason)).toContain("Tirion exited 1 (failed)");

    vi.stubEnv("FAKE_TIRION_MODE", "ok");
    await prepareBranch(config, "AY:redtest");
    const failingConfig = { ...config, testCommand: "false" };
    const { tools: failingTools } = buildIssueWorkflow({
      config: failingConfig,
      logger: createRunLogger(failingConfig.runsDir),
      date: "2026-12-20"
    });
    const failingCharacterize = failingTools[1]!.execute as unknown as ToolExec;
    const red = await failingCharacterize({ ...issueInput, issueKey: "AY:redtest" });
    expect(red).toMatchObject({ attempted: true, ok: false, committed: false });
    expect(red.reason).toBe("characterization tests failed on the unchanged code");
    expect(existsSync(join(work, "test", "characterization.test.js"))).toBe(false);
  });

  it("reports a failed characterization commit cleanly and leaves the worktree clean", async () => {
    vi.stubEnv("FAKE_TIRION_MODE", "ok");
    const { work, config, tools } = await setupLive();
    const characterize = tools[1]!.execute as unknown as ToolExec;
    await prepareBranch(config, "AY:hook");
    const hook = join(work, ".git", "hooks", "pre-commit");
    writeFileSync(hook, "#!/bin/sh\nexit 1\n");
    chmodSync(hook, 0o755);

    const result = await characterize({ ...issueInput, issueKey: "AY:hook" });
    expect(result).toMatchObject({ attempted: true, ok: false, committed: false });
    expect(String(result.reason)).toContain("git commit failed");
    expect(existsSync(join(work, "test", "characterization.test.js"))).toBe(false);
  });
});
