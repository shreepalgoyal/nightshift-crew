import { spawn } from "node:child_process";
import type { Config } from "../config.js";

export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export function runCommand(
  command: string,
  args: string[],
  options: { cwd: string; timeoutMs?: number; env?: Record<string, string>; replaceEnv?: boolean }
): Promise<CommandResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.replaceEnv ? options.env : options.env ? { ...process.env, ...options.env } : process.env,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs ?? 120_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: `${stderr}\n${error.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

/**
 * Pathspecs for staging a fix. Run logs, checkpoints, reports and the schedule file are crew
 * evidence, never part of a code fix, so they are excluded even when a worker clone writes them
 * inside the same working tree.
 */
export const FIX_PATHSPECS = [
  ".",
  ":!runs",
  ":!.omega",
  ":!.demo",
  ":!MORNING_REPORT.md",
  ":!nightly.schedule.json",
  ":!dist",
  ":!coverage",
  ":!node_modules"
];

/** Crew artifacts and generated directories that are never part of a fix commit. */
const EXCLUDED_FIX_ROOTS = new Set(["runs", ".omega", ".demo", "dist", "coverage", "node_modules"]);
const EXCLUDED_FIX_FILES = new Set(["MORNING_REPORT.md", "nightly.schedule.json"]);

export function isExcludedFixPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\.\//, "").trim();
  if (!normalized) return true;
  const parts = normalized.split("/");
  if (EXCLUDED_FIX_ROOTS.has(parts[0]!)) return true;
  return EXCLUDED_FIX_FILES.has(normalized);
}

const TEST_SOURCE_EXTENSIONS = [".js", ".cjs", ".mjs", ".ts", ".tsx", ".jsx"];

/** True only for executable test sources (never generated snapshots, images or fixtures). */
export function isTestFixPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\.\//, "").trim();
  if (!normalized) return false;
  if (!TEST_SOURCE_EXTENSIONS.some((ext) => normalized.toLowerCase().endsWith(ext))) return false;
  const parts = normalized.split("/");
  const base = parts[parts.length - 1]!.toLowerCase();
  if (parts.some((part) => part === "test" || part === "tests" || part === "__tests__" || part === "spec")) return true;
  return /\.(test|spec)\.[^.]+$/i.test(base);
}

/**
 * Paths an autonomous fix may never touch. Workflow files in a same-repo PR branch run with the
 * repository's Actions secrets, and install scripts or lockfiles execute during verification, so
 * any diff touching one of these refuses the whole fix before tests run or anything is committed.
 */
const DENIED_BASENAMES = new Set([
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lock",
  "bun.lockb",
  "sonar-project.properties"
]);

export function isDeniedFixPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\.\//, "").trim().toLowerCase();
  if (!normalized) return false;
  if (normalized === ".github" || normalized.startsWith(".github/") || normalized.includes("/.github/")) return true;
  return DENIED_BASENAMES.has(normalized.split("/").pop() ?? "");
}

export class DeniedFixPathError extends Error {
  readonly denied: string[];
  constructor(denied: string[]) {
    super(`protected path(s) touched: ${denied.join(", ")}`);
    this.name = "DeniedFixPathError";
    this.denied = denied;
  }
}

/** Thrown when the protected-path check itself could not run and must fail closed. */
export class PathCheckError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`fix path check failed: ${reason}`);
    this.name = "PathCheckError";
    this.reason = reason;
  }
}

export interface FixPathGuard {
  ok: boolean;
  denied: string[];
  /** Set when the guard could not read git state; callers must fail closed and never treat this as clean. */
  error?: string;
}

function assertFixPathsAllowed(guard: FixPathGuard): void {
  if (guard.ok) return;
  if (guard.denied.length > 0 && !guard.error) throw new DeniedFixPathError(guard.denied);
  throw new PathCheckError(guard.error ?? "could not read git diff");
}

async function pendingPaths(config: Config): Promise<string[]> {
  const status = await git(config, ["status", "--porcelain", "-z", "--untracked-files=all"]);
  if (status.code !== 0) throw new Error(`git status failed: ${status.stderr}`);
  const entries = status.stdout.split("\0");
  const paths: string[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (!entry) continue;
    const code = entry.slice(0, 2);
    const path = entry.slice(3);
    if (path) paths.push(path);
    if ((code.startsWith("R") || code.startsWith("C")) && entries[i + 1]) {
      paths.push(entries[i + 1]!);
      i += 1;
    }
  }
  return paths;
}

/** Pending working-tree paths that belong to a fix (crew artifacts and generated dirs excluded). */
export async function pendingFixPaths(config: Config): Promise<string[]> {
  if (config.mock) return [];
  return (await pendingPaths(config)).filter((path) => !isExcludedFixPath(path));
}

/**
 * Refuse a fix when pending or committed changes touch any protected path. Checks both the working
 * tree (before tests run) and the branch's commits (on resume) so a guarded path cannot slip in.
 */
export async function guardFixPaths(config: Config): Promise<FixPathGuard> {
  if (config.mock) return { ok: true, denied: [] };
  let pending: string[];
  try {
    pending = await pendingPaths(config);
  } catch (error) {
    return { ok: false, denied: [], error: `could not read pending paths: ${String(error)}` };
  }
  let diff: CommandResult;
  try {
    diff = await git(config, ["diff", "--name-only", "-z", `${config.github.defaultBranch}...HEAD`]);
  } catch (error) {
    return { ok: false, denied: [], error: `could not read committed diff: ${String(error)}` };
  }
  if (diff.code !== 0) {
    const detail = diff.stderr.trim() || `git diff exited with code ${diff.code}`;
    return { ok: false, denied: [], error: `could not read committed diff: ${detail}` };
  }
  const committed = diff.stdout.split("\0").filter(Boolean);
  const denied = [...new Set([...pending, ...committed].map((path) => path.trim()).filter(Boolean))].filter(isDeniedFixPath);
  return { ok: denied.length === 0, denied };
}

/** Branch name for one SonarQube issue. Deterministic so a re-run reuses the same branch. */
export function branchForIssue(issueKey: string): string {
  let slug = "";
  let pendingDash = false;
  for (const ch of issueKey) {
    const isAsciiAlnum =
      (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9");
    if (isAsciiAlnum) {
      if (pendingDash && slug.length > 0) slug += "-";
      pendingDash = false;
      slug += ch;
    } else {
      pendingDash = true;
    }
  }
  return `nightshift/${slug.slice(-60).toLowerCase() || "issue"}`;
}

function git(config: Config, args: string[]): Promise<CommandResult> {
  return runCommand("git", args, { cwd: config.repoRoot, timeoutMs: 60_000 });
}

export interface BranchState {
  branch: string;
  created: boolean;
  baseBranch: string;
}

/**
 * Check out a branch for the issue. Idempotent: if the branch already exists (an earlier attempt
 * created it before a crash) it is reused, not reset — so finished work is never thrown away.
 * Force checkout clears uncommitted leftovers from an earlier failed issue before starting fresh.
 */
export async function prepareBranch(config: Config, issueKey: string): Promise<BranchState> {
  const branch = branchForIssue(issueKey);
  const baseBranch = config.github.defaultBranch;
  if (config.mock) return { branch, created: true, baseBranch };

  const existing = await git(config, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
  if (existing.code === 0) {
    const checkout = await git(config, ["checkout", "-f", branch]);
    if (checkout.code !== 0) throw new Error(`git checkout ${branch} failed: ${checkout.stderr}`);
    return { branch, created: false, baseBranch };
  }

  const base = await git(config, ["checkout", "-f", baseBranch]);
  if (base.code !== 0) throw new Error(`git checkout ${baseBranch} failed: ${base.stderr}`);
  const checkout = await git(config, ["checkout", "-b", branch, baseBranch]);
  if (checkout.code !== 0) throw new Error(`git checkout -b ${branch} failed: ${checkout.stderr}`);
  return { branch, created: true, baseBranch };
}

/** Return to the base branch after an issue's branch has been pushed (or failed). */
export async function returnToBase(config: Config): Promise<void> {
  if (config.mock) return;
  await git(config, ["checkout", "-f", config.github.defaultBranch]);
}

export interface CommitState {
  committed: boolean;
  pushed: boolean;
  changedFiles: string[];
}

export interface CharacterizationCommit {
  committed: boolean;
  files: string[];
  sha: string;
}

/** Find a characterization test commit already on this branch (idempotent across a crash/resume). */
export async function existingCharacterization(
  config: Config,
  issueKey: string
): Promise<CharacterizationCommit | null> {
  if (config.mock) return null;
  const subject = `test: characterize ${issueKey} before the fix`;
  const log = await git(config, ["log", "--format=%h%x09%s", `${config.github.defaultBranch}..HEAD`]);
  if (log.code !== 0) return null;
  const line = log.stdout
    .split("\n")
    .map((entry) => entry.trim())
    .find((entry) => entry.endsWith(`\t${subject}`));
  if (!line) return null;
  const sha = line.split("\t")[0]!;
  const show = await git(config, ["show", "--name-only", "--format=", sha]);
  const files = show.stdout
    .split("\n")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .filter(isTestFixPath);
  return { committed: true, files, sha };
}

/**
 * Commit test-only characterization work as its own commit before the fix. Refuses any pending
 * non-test change so production code can never be hidden in the test commit.
 */
export async function commitCharacterization(
  config: Config,
  issueKey: string,
  files?: string[]
): Promise<CharacterizationCommit> {
  if (config.mock) return { committed: true, files: ["test/characterization.test.ts"], sha: "mock" };
  assertFixPathsAllowed(await guardFixPaths(config));
  const pending = files ?? (await pendingFixPaths(config));
  if (pending.length === 0) return { committed: false, files: [], sha: "" };
  const nonTest = pending.filter((path) => !isTestFixPath(path));
  if (nonTest.length > 0) {
    throw new Error(`characterization may only change test files; touched ${nonTest.join(", ")}`);
  }
  const add = await git(config, ["add", "-A", "--", ...pending]);
  if (add.code !== 0) throw new Error(`git add failed: ${add.stderr}`);
  const commit = await git(config, ["commit", "-m", `test: characterize ${issueKey} before the fix`]);
  if (commit.code !== 0 && !`${commit.stdout}\n${commit.stderr}`.includes("nothing to commit")) {
    throw new Error(`git commit failed: ${commit.stderr}`);
  }
  const sha = await git(config, ["rev-parse", "--short", "HEAD"]);
  return { committed: true, files: pending, sha: sha.stdout.trim() };
}

/** Untracked fix files (never ignored or crew artifacts) that a reset may remove. */
async function untrackedFixPaths(config: Config): Promise<string[]> {
  const listed = await git(config, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (listed.code !== 0) return [];
  return listed.stdout.split("\0").filter(Boolean).filter((path) => !isExcludedFixPath(path));
}

/**
 * Discard uncommitted fix work on the current branch. Only untracked fix files are removed;
 * ignored files and crew artifacts (runs, reports, coverage, node_modules) are never touched.
 */
export async function resetWorktree(config: Config): Promise<void> {
  if (config.mock) return;
  const untracked = await untrackedFixPaths(config);
  await git(config, ["reset", "--hard", "HEAD"]);
  if (untracked.length > 0) await git(config, ["clean", "-fd", "--", ...untracked]);
}

/**
 * Stage and commit any work on the current branch, then push it. Idempotent across a crash:
 * if the commit already exists ahead of the base branch it is detected and pushed again.
 */
export async function commitAndPush(
  config: Config,
  branch: string,
  issueKey: string
): Promise<CommitState> {
  if (config.mock) return { committed: true, pushed: true, changedFiles: ["mock/file.ts"] };

  assertFixPathsAllowed(await guardFixPaths(config));

  // Stage only the files that belong to a fix. Passing git the exclusion pathspecs directly
  // makes it complain about gitignored directories such as coverage/ and node_modules/, so the
  // filter lives here and git receives plain file paths.
  const pending = await pendingFixPaths(config);

  if (pending.length > 0) {
    const add = await git(config, ["add", "-A", "--", ...pending]);
    if (add.code !== 0) throw new Error(`git add failed: ${add.stderr}`);
    const commit = await git(config, ["commit", "-m", `fix(sonar): ${issueKey}`]);
    if (commit.code !== 0 && !`${commit.stdout}\n${commit.stderr}`.includes("nothing to commit")) {
      throw new Error(`git commit failed: ${commit.stderr}`);
    }
  }

  // The commit may already exist even when the working tree is clean (resume after a crash).
  const ahead = await git(config, ["rev-list", "--count", `${config.github.defaultBranch}..HEAD`]);
  if (ahead.code !== 0) throw new Error(`git rev-list failed: ${ahead.stderr}`);
  const commitsAhead = Number(ahead.stdout.trim());
  if (!Number.isFinite(commitsAhead) || commitsAhead === 0) {
    return { committed: false, pushed: false, changedFiles: [] };
  }

  const names = await git(config, ["diff", "--name-only", `${config.github.defaultBranch}...HEAD`]);
  const changedFiles = names.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  // A branch that only carries characterization tests has no fix yet; never push or advertise it.
  if (!changedFiles.some((file) => !isTestFixPath(file))) {
    return { committed: false, pushed: false, changedFiles: [] };
  }

  const push = await git(config, ["push", "-u", "origin", branch]);
  if (push.code !== 0) throw new Error(`git push failed: ${push.stderr}`);
  return { committed: true, pushed: true, changedFiles };
}

/**
 * Environment variables a test command may inherit. Everything else in the parent process
 * (tokens, webhooks, API keys) stays out of the test child.
 */
const TEST_ENV_ALLOWLIST = [
  "PATH",
  "PATHEXT",
  "HOME",
  "USERPROFILE",
  "SystemRoot",
  "ComSpec",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "CI",
  "NODE_ENV",
  "NO_COLOR",
  "FORCE_COLOR",
  "npm_config_cache",
  "npm_config_userconfig",
  "npm_config_offline",
  "npm_config_prefer_offline",
  "npm_config_update_notifier",
  "NPM_CONFIG_CACHE",
  "NPM_CONFIG_USERCONFIG",
  "NPM_CONFIG_OFFLINE",
  "NPM_CONFIG_PREFER_OFFLINE"
] as const;

/** Build an allowlisted environment for the test child instead of inheriting process.env. */
function testProcessEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of TEST_ENV_ALLOWLIST) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/** Run the configured test command on the current branch. */
export async function runTests(config: Config): Promise<{ ok: boolean; output: string }> {
  if (config.mock) {
    await new Promise((resolve) => setTimeout(resolve, config.stepDelayMs));
    return { ok: true, output: "mock: all tests passed" };
  }
  const [command, ...args] = config.testCommand.split(/\s+/).filter(Boolean);
  if (!command) return { ok: false, output: "NIGHTSHIFT_TEST_COMMAND is empty" };
  const result = await runCommand(command, args, {
    cwd: config.repoRoot,
    timeoutMs: 10 * 60_000,
    env: testProcessEnv(),
    replaceEnv: true
  });
  const output = `${result.stdout}\n${result.stderr}`.trim();
  return { ok: result.code === 0, output: output.slice(-4_000) };
}

export interface PrResult {
  opened: boolean;
  url: string;
  number: number | null;
  existing: boolean;
  output: string;
}

/** Open a PR for the branch unless one already exists (idempotent after a crash). */
export async function openPullRequest(
  config: Config,
  branch: string,
  title: string,
  body: string,
  options: { draft?: boolean } = {}
): Promise<PrResult> {
  if (config.mock) {
    const slug = branch.split("/").pop() ?? "mock";
    return { opened: true, url: `https://github.com/mock/mock/pull/${slug}`, number: null, existing: false, output: "mock PR" };
  }

  const repo = config.github.repo.trim();
  if (!repo) {
    return {
      opened: false,
      url: "",
      number: null,
      existing: false,
      output: "GITHUB_REPO is required to open pull requests"
    };
  }

  const existing = await runCommand(
    "gh",
    ["pr", "list", "--repo", repo, "--head", branch, "--state", "open", "--json", "url,number", "--jq", ".[0] // empty"],
    { cwd: config.repoRoot, timeoutMs: 60_000 }
  );
  if (existing.code === 0 && existing.stdout.trim()) {
    try {
      const parsed = JSON.parse(existing.stdout) as { url?: string; number?: number };
      if (parsed.url) {
        return { opened: false, url: parsed.url, number: parsed.number ?? null, existing: true, output: existing.stdout };
      }
    } catch {
      // fall through and create
    }
  }

  const create = await runCommand(
    "gh",
    [
      "pr",
      "create",
      "--repo",
      repo,
      "--base",
      config.github.defaultBranch,
      "--head",
      branch,
      "--title",
      title,
      "--body",
      body,
      ...(options.draft ? ["--draft"] : [])
    ],
    { cwd: config.repoRoot, timeoutMs: 90_000 }
  );
  if (create.code !== 0) {
    return { opened: false, url: "", number: null, existing: false, output: `${create.stdout}\n${create.stderr}`.trim() };
  }
  const url = (create.stdout.match(/https:\/\/\S+/) ?? [""])[0];
  const number = url ? Number(url.split("/").pop()) || null : null;
  return { opened: true, url, number, existing: false, output: create.stdout.trim() };
}

/** Mark an existing pull request as ready for review, optionally updating its body. */
export async function markPullRequestReady(
  config: Config,
  number: number | null,
  body?: string
): Promise<{ ok: boolean; output: string }> {
  if (config.mock) {
    return { ok: true, output: "mock: pull request marked ready" };
  }
  if (number === null) {
    return { ok: false, output: "no pull request number to mark ready" };
  }

  const repo = config.github.repo.trim();
  if (!repo) {
    return { ok: false, output: "GITHUB_REPO is required to update pull requests" };
  }

  const ready = await runCommand("gh", ["pr", "ready", String(number), "--repo", repo], {
    cwd: config.repoRoot,
    timeoutMs: 60_000
  });
  const readyOutput = `${ready.stdout}\n${ready.stderr}`.trim();
  if (ready.code !== 0) {
    return { ok: false, output: readyOutput };
  }

  if (typeof body === "string" && body.length > 0) {
    const edit = await runCommand("gh", ["pr", "edit", String(number), "--repo", repo, "--body", body], {
      cwd: config.repoRoot,
      timeoutMs: 60_000
    });
    const editOutput = `${edit.stdout}\n${edit.stderr}`.trim();
    return { ok: edit.code === 0, output: editOutput };
  }

  return { ok: true, output: readyOutput };
}
