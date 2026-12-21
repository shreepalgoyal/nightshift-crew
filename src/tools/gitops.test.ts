import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { git, initGitRepo, mockConfig, tempDir } from "../test-utils.js";
import {
  branchForIssue,
  commitAndPush,
  commitCharacterization,
  DeniedFixPathError,
  existingCharacterization,
  FIX_PATHSPECS,
  guardFixPaths,
  isDeniedFixPath,
  isExcludedFixPath,
  isTestFixPath,
  markPullRequestReady,
  openPullRequest,
  pendingFixPaths,
  prepareBranch,
  resetWorktree,
  returnToBase,
  runCommand,
  runTests
} from "./gitops.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("protected path guard", () => {
  it("classifies workflows, lockfiles, package.json and Sonar config as denied", () => {
    for (const path of [
      ".github/workflows/ci.yml",
      ".github/actions/x/action.yml",
      "package.json",
      "packages/sub/package.json",
      "package-lock.json",
      "npm-shrinkwrap.json",
      "yarn.lock",
      "pnpm-lock.yaml",
      "bun.lockb",
      "sonar-project.properties"
    ]) {
      expect(isDeniedFixPath(path), path).toBe(true);
    }
    for (const path of ["src/tgen-generator.js", "test/unit.js", "README.md", ".gitignore", "src/github.ts"]) {
      expect(isDeniedFixPath(path), path).toBe(false);
    }
  });

  it("refuses to commit or push a fix touching a protected path", async () => {
    const root = tempDir("nightshift-deny-");
    const { origin } = await initGitRepo(root);
    const work = join(root, "work");
    const config = mockConfig(work, {
      mock: false,
      github: { repo: "owner/repo", defaultBranch: "main" },
      testCommand: "true"
    });
    const branch = (await prepareBranch(config, "AY:deny")).branch;

    mkdirSync(join(work, ".github", "workflows"), { recursive: true });
    writeFileSync(join(work, ".github", "workflows", "ci.yml"), "name: injected\n");
    writeFileSync(join(work, "src-fix.ts"), "export const fixed = true;\n");

    const guard = await guardFixPaths(config);
    expect(guard).toEqual({ ok: false, denied: [".github/workflows/ci.yml"] });

    await expect(commitAndPush(config, branch, "AY:deny")).rejects.toMatchObject({
      name: "DeniedFixPathError",
      denied: [".github/workflows/ci.yml"]
    } satisfies Partial<DeniedFixPathError>);

    const commits = await git(work, ["rev-list", "--count", `main..${branch}`]);
    expect(commits).toBe("0");
    const remoteHeads = await runCommand("git", ["ls-remote", "--heads", origin, branch], { cwd: work });
    expect(remoteHeads.stdout.trim()).toBe("");
    expect(await git(work, ["status", "--porcelain"])).toContain("src-fix.ts");
  });

  it("also refuses already committed protected changes and allows ordinary fixes", async () => {
    const root = tempDir("nightshift-deny-commit-");
    await initGitRepo(root);
    const work = join(root, "work");
    const config = mockConfig(work, {
      mock: false,
      github: { repo: "owner/repo", defaultBranch: "main" },
      testCommand: "true"
    });
    const branch = (await prepareBranch(config, "AY:lock")).branch;
    writeFileSync(join(work, "package-lock.json"), "{}\n");
    await git(work, ["add", "package-lock.json"]);
    await git(work, ["commit", "-m", "sneak in a lockfile"]);
    await expect(guardFixPaths(config)).resolves.toEqual({ ok: false, denied: ["package-lock.json"] });

    const clean = (await prepareBranch(config, "AY:clean")).branch;
    writeFileSync(join(work, "src-fix.ts"), "export const fixed = true;\n");
    expect(await guardFixPaths(config)).toEqual({ ok: true, denied: [] });
    expect(await commitAndPush(config, clean, "AY:clean")).toMatchObject({ committed: true, pushed: true, changedFiles: ["src-fix.ts"] });
  });

  it("fails closed when git cannot report the committed diff", async () => {
    const root = tempDir("nightshift-guard-diff-");
    await initGitRepo(root);
    const work = join(root, "work");
    const config = mockConfig(work, {
      mock: false,
      github: { repo: "owner/repo", defaultBranch: "main" },
      testCommand: "true"
    });
    const branch = (await prepareBranch(config, "AY:diff-fail")).branch;
    mkdirSync(join(work, ".github", "workflows"), { recursive: true });
    writeFileSync(join(work, ".github", "workflows", "evil.yml"), "name: evil\n");
    await git(work, ["add", ".github/workflows/evil.yml"]);
    await git(work, ["commit", "-m", "sneak in a workflow"]);

    // Control: real git catches the committed protected path.
    expect(await guardFixPaths(config)).toEqual({ ok: false, denied: [".github/workflows/evil.yml"] });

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

    vi.stubEnv("PATH", `${binDir}:${process.env.PATH}`);
    const guard = await guardFixPaths(config);
    expect(guard.ok).toBe(false);
    expect(guard.denied).toEqual([]);
    expect(guard.error).toContain("simulated git diff failure");

    await expect(commitAndPush(config, branch, "AY:diff-fail")).rejects.toMatchObject({
      name: "PathCheckError"
    });
    await expect(commitAndPush(config, branch, "AY:diff-fail")).rejects.toThrow(/simulated git diff failure/);
  });
});

describe("commitAndPush staging", () => {
  it("ignores generated coverage/node_modules and crew artifacts while committing the fix", async () => {
    const root = tempDir("nightshift-stage-");
    await initGitRepo(root);
    const work = join(root, "work");
    writeFileSync(join(work, ".gitignore"), "coverage/\nnode_modules/\n");
    await git(work, ["add", ".gitignore"]);
    await git(work, ["commit", "-q", "-m", "ignore generated dirs"]);
    const config = mockConfig(work, {
      mock: false,
      github: { repo: "owner/repo", defaultBranch: "main" },
      testCommand: "true"
    });
    const branch = (await prepareBranch(config, "AY:stage")).branch;

    mkdirSync(join(work, "coverage"), { recursive: true });
    mkdirSync(join(work, "node_modules", "pkg"), { recursive: true });
    mkdirSync(join(work, "runs"), { recursive: true });
    writeFileSync(join(work, "coverage", "lcov.info"), "SF:src/a.ts\n");
    writeFileSync(join(work, "node_modules", "pkg", "index.js"), "module.exports = 1;\n");
    writeFileSync(join(work, "runs", "2026-12-20.jsonl"), "{}\n");
    writeFileSync(join(work, "MORNING_REPORT.md"), "# report\n");
    writeFileSync(join(work, "src-fix.ts"), "export const fixed = true;\n");

    expect(isExcludedFixPath("coverage/lcov.info")).toBe(true);
    expect(isExcludedFixPath("node_modules/pkg/index.js")).toBe(true);
    expect(isExcludedFixPath("runs/2026-12-20.jsonl")).toBe(true);
    expect(isExcludedFixPath("MORNING_REPORT.md")).toBe(true);
    expect(isExcludedFixPath("src/tools/gitops.ts")).toBe(false);

    const state = await commitAndPush(config, branch, "AY:stage");
    expect(state).toMatchObject({ committed: true, pushed: true, changedFiles: ["src-fix.ts"] });
    const files = await git(work, ["show", "--pretty=format:", "--name-only", "HEAD"]);
    expect(files.split("\n").filter(Boolean)).toEqual(["src-fix.ts"]);
    expect(await git(work, ["status", "--porcelain"])).toContain("MORNING_REPORT.md");
  });
});

describe("characterization commits", () => {
  it("classifies only executable test sources as test files", () => {
    for (const path of [
      "test/generator.test.js",
      "tests/helpers.ts",
      "src/__tests__/a.spec.tsx",
      "src/a.test.ts",
      "test/nested/case.mjs"
    ]) {
      expect(isTestFixPath(path), path).toBe(true);
    }
    for (const path of [
      "src/tgen-generator.js",
      "test/__snapshots__/a.snap",
      "test/fixtures/data.json",
      "README.md",
      ".github/workflows/ci.yml"
    ]) {
      expect(isTestFixPath(path), path).toBe(false);
    }
  });

  it("commits characterization tests as a separate first commit, then the fix", async () => {
    const root = tempDir("nightshift-char-");
    await initGitRepo(root);
    const work = join(root, "work");
    const config = mockConfig(work, {
      mock: false,
      github: { repo: "owner/repo", defaultBranch: "main" },
      testCommand: "true"
    });
    const branch = (await prepareBranch(config, "AY:char")).branch;

    mkdirSync(join(work, "test"), { recursive: true });
    writeFileSync(join(work, "test", "characterization.test.js"), "test('locks current behavior', () => {});\n");
    expect(await pendingFixPaths(config)).toEqual(["test/characterization.test.js"]);

    const first = await commitCharacterization(config, "AY:char");
    expect(first).toEqual({ committed: true, files: ["test/characterization.test.js"], sha: first.sha });
    expect(first.sha).toMatch(/^[0-9a-f]+$/);
    expect(await git(work, ["log", "-1", "--pretty=%s"])).toBe("test: characterize AY:char before the fix");
    expect(await existingCharacterization(config, "AY:char")).toEqual(first);
    expect(await existingCharacterization(config, "OTHER")).toBeNull();

    // The fix happens as a second commit; both files reach the remote branch together.
    await resetWorktree(config);
    writeFileSync(join(work, "src-fix.ts"), "export const fixed = true;\n");
    const state = await commitAndPush(config, branch, "AY:char");
    expect(state).toMatchObject({ committed: true, pushed: true });
    expect([...state.changedFiles].sort()).toEqual(["src-fix.ts", "test/characterization.test.js"]);
    const subjects = (await git(work, ["log", "--format=%s", "main..HEAD"])).split("\n");
    expect(subjects).toEqual(["fix(sonar): AY:char", "test: characterize AY:char before the fix"]);
    const committed = (await git(work, ["show", "--name-only", "--format=", "HEAD"])).split("\n").filter(Boolean);
    expect(committed).toEqual(["src-fix.ts"]);
  });

  it("refuses a characterization commit that touches production files", async () => {
    const root = tempDir("nightshift-char-deny-");
    await initGitRepo(root);
    const work = join(root, "work");
    const config = mockConfig(work, {
      mock: false,
      github: { repo: "owner/repo", defaultBranch: "main" },
      testCommand: "true"
    });
    await prepareBranch(config, "AY:mixed");
    mkdirSync(join(work, "test"), { recursive: true });
    writeFileSync(join(work, "test", "characterization.test.js"), "test('x', () => {});\n");
    writeFileSync(join(work, "src-fix.ts"), "export const fixed = true;\n");
    await expect(commitCharacterization(config, "AY:mixed")).rejects.toThrow(/only change test files/);
    expect(await git(work, ["rev-list", "--count", "main..HEAD"])).toBe("0");
  });

  it("never pushes a branch that only contains characterization tests", async () => {
    const root = tempDir("nightshift-char-only-");
    const { origin } = await initGitRepo(root);
    const work = join(root, "work");
    const config = mockConfig(work, {
      mock: false,
      github: { repo: "owner/repo", defaultBranch: "main" },
      testCommand: "true"
    });
    const branch = (await prepareBranch(config, "AY:only-tests")).branch;
    mkdirSync(join(work, "test"), { recursive: true });
    writeFileSync(join(work, "test", "characterization.test.js"), "test('x', () => {});\n");
    await commitCharacterization(config, "AY:only-tests");
    expect(await commitAndPush(config, branch, "AY:only-tests")).toEqual({ committed: false, pushed: false, changedFiles: [] });
    const remoteHeads = await runCommand("git", ["ls-remote", "--heads", origin, branch], { cwd: work });
    expect(remoteHeads.stdout.trim()).toBe("");
  });
});

describe("resetWorktree", () => {
  it("discards uncommitted fix work but keeps crew artifacts and ignored files", async () => {
    const root = tempDir("nightshift-reset-");
    await initGitRepo(root);
    const work = join(root, "work");
    writeFileSync(join(work, ".gitignore"), "coverage/\n");
    await git(work, ["add", ".gitignore"]);
    await git(work, ["commit", "-q", "-m", "ignore coverage"]);
    const config = mockConfig(work, {
      mock: false,
      github: { repo: "owner/repo", defaultBranch: "main" },
      testCommand: "true"
    });
    await prepareBranch(config, "AY:reset");

    writeFileSync(join(work, "README.md"), "changed tracked file\n");
    writeFileSync(join(work, "partial-fix.ts"), "export const partial = true;\n");
    mkdirSync(join(work, "coverage"), { recursive: true });
    mkdirSync(join(work, "runs"), { recursive: true });
    writeFileSync(join(work, "coverage", "lcov.info"), "SF:src/a.ts\n");
    writeFileSync(join(work, "runs", "night.jsonl"), "{}\n");
    writeFileSync(join(work, "MORNING_REPORT.md"), "# report\n");

    await resetWorktree(config);
    expect(readFileSync(join(work, "README.md"), "utf8")).toBe("# test repo\n");
    expect(existsSync(join(work, "partial-fix.ts"))).toBe(false);
    expect(existsSync(join(work, "coverage", "lcov.info"))).toBe(true);
    expect(existsSync(join(work, "runs", "night.jsonl"))).toBe(true);
    expect(existsSync(join(work, "MORNING_REPORT.md"))).toBe(true);
  });
});

describe("branchForIssue", () => {
  it("builds a deterministic, filesystem-safe branch name", () => {
    expect(branchForIssue("AYabc123")).toBe("nightshift/ayabc123");
    expect(branchForIssue("typescript:S1854:src/a.ts")).toBe("nightshift/typescript-s1854-src-a-ts");
    expect(branchForIssue("!!!")).toBe("nightshift/issue");
  });
});

describe("mock mode", () => {
  const config = mockConfig("/tmp/gitops-mock");

  it("short-circuits git, tests and PR calls with canned values", async () => {
    expect(await prepareBranch(config, "AY-1")).toEqual({ branch: "nightshift/ay-1", created: true, baseBranch: "main" });
    await expect(returnToBase(config)).resolves.toBeUndefined();
    expect(await commitAndPush(config, "nightshift/ay-1", "AY-1")).toEqual({
      committed: true,
      pushed: true,
      changedFiles: ["mock/file.ts"]
    });
    await expect(runTests(config)).resolves.toMatchObject({ ok: true });
    const pr = await openPullRequest(config, "nightshift/ay-1", "fix", "body");
    expect(pr).toMatchObject({ opened: true, url: "https://github.com/mock/mock/pull/ay-1", number: null, existing: false });
  });
});

describe("live git operations against a temp repo", () => {
  async function setup() {
    const root = tempDir("nightshift-git-");
    const { origin } = await initGitRepo(root);
    const work = join(root, "work");
    const config = mockConfig(work, {
      mock: false,
      github: { repo: "owner/repo", defaultBranch: "main" },
      testCommand: "true"
    });
    return { root, origin, work, config };
  }

  it("creates, reuses and cleans the issue branch", async () => {
    const { config, work } = await setup();

    writeFileSync(join(work, "README.md"), "# dirty leftover from a failed attempt\n");
    const first = await prepareBranch(config, "AY:1");
    expect(first).toEqual({ branch: "nightshift/ay-1", created: true, baseBranch: "main" });
    expect(await git(work, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("nightshift/ay-1");
    expect(await git(work, ["status", "--porcelain"])).toBe("");

    await returnToBase(config);
    expect(await git(work, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");

    const again = await prepareBranch(config, "AY:1");
    expect(again).toEqual({ branch: "nightshift/ay-1", created: false, baseBranch: "main" });
    expect(await git(work, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("nightshift/ay-1");
  });

  it("commits only fix files, excludes crew artifacts, pushes, and is idempotent across a resume", async () => {
    const { config, work, origin } = await setup();
    const branch = (await prepareBranch(config, "AY:1")).branch;

    writeFileSync(join(work, "src-fix.ts"), "export const fixed = true;\n");
    writeFileSync(join(work, "MORNING_REPORT.md"), "# report\n");
    writeFileSync(join(work, "nightly.schedule.json"), "{}\n");
    for (const dir of ["runs", ".omega", ".demo", "coverage", "dist"]) mkdirSync(join(work, dir), { recursive: true });
    writeFileSync(join(work, "runs", "2026-12-19.jsonl"), "{}\n");
    writeFileSync(join(work, ".omega", "state.json"), "{}\n");
    writeFileSync(join(work, ".demo", "demo.txt"), "x\n");
    writeFileSync(join(work, "coverage", "lcov.info"), "x\n");
    writeFileSync(join(work, "dist", "out.js"), "x\n");

    const state = await commitAndPush(config, branch, "AY:1");
    expect(state).toEqual({ committed: true, pushed: true, changedFiles: ["src-fix.ts"] });

    const committedFiles = (await git(origin, ["show", "--name-only", "--format=", `refs/heads/${branch}`])).split("\n").filter(Boolean).sort();
    expect(committedFiles).toEqual(["src-fix.ts"]);
    expect(FIX_PATHSPECS).toContain(":!runs");
    expect(FIX_PATHSPECS).toContain(":!MORNING_REPORT.md");

    // Simulate a crash between commit and checkpoint: the step runs again with a clean tree.
    const beforeResume = await git(origin, ["rev-parse", `refs/heads/${branch}`]);
    const resumed = await commitAndPush(config, branch, "AY:1");
    expect(resumed).toEqual({ committed: true, pushed: true, changedFiles: ["src-fix.ts"] });
    expect(await git(origin, ["rev-parse", `refs/heads/${branch}`])).toBe(beforeResume);

    const unchanged = await prepareBranch(config, "AY:2");
    expect(unchanged.branch).toBe("nightshift/ay-2");
    expect(await commitAndPush(config, unchanged.branch, "AY:2")).toEqual({ committed: false, pushed: false, changedFiles: [] });
  });

  it("runs the configured test command and reports failures", async () => {
    const { config, work } = await setup();
    await expect(runTests(config)).resolves.toMatchObject({ ok: true });

    const failing = { ...config, testCommand: "false" };
    const result = await runTests(failing);
    expect(result.ok).toBe(false);

    const empty = { ...config, testCommand: "   " };
    expect((await runTests(empty)).ok).toBe(false);
    expect(existsSync(join(work, "src-fix.ts"))).toBe(false);
  });

  it("runs the configured test command without leaking parent environment secrets", async () => {
    const { config, root } = await setup();
    const binDir = join(root, "bin");
    mkdirSync(binDir, { recursive: true });
    const probe = join(binDir, "probe-env");
    writeFileSync(
      probe,
      [
        "#!/bin/sh",
        'printf \'SONAR_TOKEN=%s\\n\' "${SONAR_TOKEN-}"',
        'printf \'GH_TOKEN=%s\\n\' "${GH_TOKEN-}"',
        'printf \'OPENROUTER_API_KEY=%s\\n\' "${OPENROUTER_API_KEY-}"',
        'printf \'DISCORD_WEBHOOK_URL=%s\\n\' "${DISCORD_WEBHOOK_URL-}"',
        'printf \'NS_CANARY_SECRET=%s\\n\' "${NS_CANARY_SECRET-}"',
        'if [ -n "${PATH-}" ]; then echo "PATH=present"; fi'
      ].join("\n")
    );
    chmodSync(probe, 0o755);

    vi.stubEnv("PATH", `${binDir}:${process.env.PATH}`);
    vi.stubEnv("SONAR_TOKEN", "fake-sonar-token");
    vi.stubEnv("GH_TOKEN", "fake-gh-token");
    vi.stubEnv("OPENROUTER_API_KEY", "fake-openrouter-key");
    vi.stubEnv("DISCORD_WEBHOOK_URL", "https://example.invalid/fake-webhook");
    vi.stubEnv("NS_CANARY_SECRET", "fake-canary-secret");

    const result = await runTests({ ...config, testCommand: "probe-env" });
    expect(result.ok).toBe(true);
    expect(result.output).toContain("SONAR_TOKEN=\n");
    expect(result.output).toContain("GH_TOKEN=\n");
    expect(result.output).toContain("OPENROUTER_API_KEY=\n");
    expect(result.output).toContain("DISCORD_WEBHOOK_URL=\n");
    expect(result.output).toContain("NS_CANARY_SECRET=\n");
    expect(result.output).toContain("PATH=present");
    for (const secret of [
      "fake-sonar-token",
      "fake-gh-token",
      "fake-openrouter-key",
      "https://example.invalid/fake-webhook",
      "fake-canary-secret"
    ]) {
      expect(result.output).not.toContain(secret);
    }
  });

  function writeFakeGh(root: string): string {
    const binDir = join(root, "bin");
    mkdirSync(binDir, { recursive: true });
    const gh = join(binDir, "gh");
    writeFileSync(
      gh,
      [
        "#!/bin/sh",
        'if [ -n "$FAKE_GH_LOG" ]; then echo "$@" >> "$FAKE_GH_LOG"; fi',
        'if [ "$1" = "pr" ] && [ "$2" = "list" ]; then',
        '  if [ -f "$FAKE_GH_STATE" ]; then url=$(cat "$FAKE_GH_STATE"); printf \'{"url":"%s","number":42}\' "$url"; fi',
        "  exit 0",
        "fi",
        'if [ "$1" = "pr" ] && [ "$2" = "create" ]; then',
        '  if [ "$FAKE_GH_FAIL" = "1" ]; then echo "create failed" >&2; exit 1; fi',
        '  echo "https://github.com/owner/repo/pull/42" > "$FAKE_GH_STATE"',
        '  echo "https://github.com/owner/repo/pull/42"',
        "  exit 0",
        "fi",
        'if [ "$1" = "pr" ] && [ "$2" = "ready" ]; then',
        "  exit 0",
        "fi",
        'if [ "$1" = "pr" ] && [ "$2" = "edit" ]; then',
        "  exit 0",
        "fi",
        "exit 2"
      ].join("\n")
    );
    chmodSync(gh, 0o755);
    return binDir;
  }

  it("opens a PR once and reuses the existing one on retry", async () => {
    const { config, root } = await setup();
    const binDir = writeFakeGh(root);
    vi.stubEnv("PATH", `${binDir}:${process.env.PATH}`);
    const state = join(root, "gh-state");
    vi.stubEnv("FAKE_GH_STATE", state);
    vi.stubEnv("FAKE_GH_FAIL", "0");
    vi.stubEnv("FAKE_GH_LOG", join(root, "existing.log"));

    const created = await openPullRequest(config, "nightshift/ay-1", "fix(sonar): AY-1", "body");
    expect(created).toMatchObject({ opened: true, existing: false, url: "https://github.com/owner/repo/pull/42", number: 42 });

    const existing = await openPullRequest(config, "nightshift/ay-1", "fix(sonar): AY-1", "body");
    expect(existing).toMatchObject({ opened: false, existing: true, url: "https://github.com/owner/repo/pull/42", number: 42 });
    expect(readFileSync(state, "utf8")).toContain("/pull/42");

    vi.stubEnv("FAKE_GH_STATE", join(root, "gh-fail-state"));
    vi.stubEnv("FAKE_GH_FAIL", "1");
    const failed = await openPullRequest(config, "nightshift/ay-9", "fix(sonar): AY-9", "body");
    expect(failed).toMatchObject({ opened: false, existing: false, url: "" });
    expect(failed.output).toContain("create failed");
  });

  it("pins every gh pull request command to the configured repo", async () => {
    const { config, root } = await setup();
    const binDir = writeFakeGh(root);
    vi.stubEnv("PATH", `${binDir}:${process.env.PATH}`);
    const log = join(root, "gh-repo.log");
    vi.stubEnv("FAKE_GH_LOG", log);
    vi.stubEnv("FAKE_GH_STATE", join(root, "gh-repo-state"));
    vi.stubEnv("FAKE_GH_FAIL", "0");

    await openPullRequest(config, "nightshift/ay-4", "fix(sonar): AY-4", "body");
    await markPullRequestReady(config, 42, "new body");

    const prCalls = readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line.startsWith("pr "));
    expect(prCalls.length).toBeGreaterThanOrEqual(4);
    for (const call of prCalls) {
      expect(call).toContain(`--repo ${config.github.repo}`);
    }
  });

  it("refuses pull request commands when the configured repo is blank", async () => {
    const { config, root } = await setup();
    const binDir = writeFakeGh(root);
    vi.stubEnv("PATH", `${binDir}:${process.env.PATH}`);
    const log = join(root, "gh-norepo.log");
    vi.stubEnv("FAKE_GH_LOG", log);
    const noRepo = { ...config, github: { ...config.github, repo: "  " } };

    const pr = await openPullRequest(noRepo, "nightshift/ay-5", "fix(sonar): AY-5", "body");
    expect(pr).toMatchObject({ opened: false, existing: false, url: "" });
    expect(pr.output).toContain("GITHUB_REPO is required");

    const ready = await markPullRequestReady(noRepo, 42, "new body");
    expect(ready).toMatchObject({ ok: false });
    expect(ready.output).toContain("GITHUB_REPO is required");
    expect(existsSync(log)).toBe(false);
  });

  it("passes --draft to gh when opening a draft PR", async () => {
    const { config, root } = await setup();
    const binDir = writeFakeGh(root);
    vi.stubEnv("PATH", `${binDir}:${process.env.PATH}`);
    vi.stubEnv("FAKE_GH_STATE", join(root, "gh-draft-state"));
    vi.stubEnv("FAKE_GH_FAIL", "0");
    const log = join(root, "gh-draft.log");
    vi.stubEnv("FAKE_GH_LOG", log);

    const created = await openPullRequest(config, "nightshift/ay-2", "fix(sonar): AY-2", "body", { draft: true });
    expect(created).toMatchObject({ opened: true, existing: false, url: "https://github.com/owner/repo/pull/42", number: 42 });
    expect(readFileSync(log, "utf8")).toContain("--draft");
    expect(readFileSync(log, "utf8")).toContain("pr create");
  });

  it("omits --draft from gh when the draft option is absent", async () => {
    const { config, root } = await setup();
    const binDir = writeFakeGh(root);
    vi.stubEnv("PATH", `${binDir}:${process.env.PATH}`);
    vi.stubEnv("FAKE_GH_STATE", join(root, "gh-nodraft-state"));
    vi.stubEnv("FAKE_GH_FAIL", "0");
    const log = join(root, "gh-nodraft.log");
    vi.stubEnv("FAKE_GH_LOG", log);

    const created = await openPullRequest(config, "nightshift/ay-3", "fix(sonar): AY-3", "body");
    expect(created).toMatchObject({ opened: true, existing: false });
    const recorded = readFileSync(log, "utf8");
    expect(recorded).toContain("pr create");
    expect(recorded).not.toContain("--draft");
  });

  it("marks a pull request ready and updates its body", async () => {
    const { config, root } = await setup();
    const binDir = writeFakeGh(root);
    vi.stubEnv("PATH", `${binDir}:${process.env.PATH}`);
    vi.stubEnv("FAKE_GH_STATE", join(root, "gh-ready-state"));
    vi.stubEnv("FAKE_GH_FAIL", "0");
    const log = join(root, "gh-ready.log");
    vi.stubEnv("FAKE_GH_LOG", log);

    const result = await markPullRequestReady(config, 42, "new body");
    expect(result.ok).toBe(true);
    const recorded = readFileSync(log, "utf8");
    expect(recorded).toContain("pr ready 42 --repo owner/repo");
    expect(recorded).toContain("pr edit 42 --repo owner/repo --body new body");
  });

  it("marks a pull request ready without a body edit when no body is given", async () => {
    const { config, root } = await setup();
    const binDir = writeFakeGh(root);
    vi.stubEnv("PATH", `${binDir}:${process.env.PATH}`);
    vi.stubEnv("FAKE_GH_STATE", join(root, "gh-ready-no-body-state"));
    vi.stubEnv("FAKE_GH_FAIL", "0");
    const log = join(root, "gh-ready-no-body.log");
    vi.stubEnv("FAKE_GH_LOG", log);

    const result = await markPullRequestReady(config, 42);
    expect(result.ok).toBe(true);
    const recorded = readFileSync(log, "utf8");
    expect(recorded).toContain("pr ready 42");
    expect(recorded).not.toContain("pr edit");
  });

  it("fails to mark ready when there is no pull request number", async () => {
    const { config } = await setup();
    const result = await markPullRequestReady(config, null);
    expect(result).toEqual({ ok: false, output: "no pull request number to mark ready" });
  });
});

describe("markPullRequestReady mock mode", () => {
  const config = mockConfig("/tmp/gitops-mock-ready");

  it("returns a canned success without running gh", async () => {
    const result = await markPullRequestReady(config, 42, "new body");
    expect(result).toEqual({ ok: true, output: "mock: pull request marked ready" });
  });
});
