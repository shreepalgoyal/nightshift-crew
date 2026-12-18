import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, type Config } from "./config.js";
import { runCommand } from "./tools/gitops.js";

/** Fresh temp directory. Lives under the OS temp dir; never inside the repository. */
export function tempDir(prefix = "nightshift-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** Mock-mode config rooted at `root` with zero step delays. */
export function mockConfig(root: string, overrides: Partial<Config> = {}): Config {
  return loadConfig({
    repoRoot: root,
    runsDir: join(root, "runs"),
    stateDir: join(root, ".omega"),
    model: "echo",
    reviewerModel: "echo",
    mock: true,
    stepDelayMs: 0,
    ...overrides
  });
}

export async function git(dir: string, args: string[]): Promise<string> {
  const result = await runCommand("git", args, { cwd: dir, timeoutMs: 30_000 });
  if (result.code !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stdout}\n${result.stderr}`);
  }
  return result.stdout.trim();
}

/**
 * Create a local git repo on `main` with one commit, wired to a bare origin remote.
 * Everything stays inside temp directories — tests never touch a real remote.
 */
export async function initGitRepo(root: string): Promise<{ origin: string }> {
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  await runCommand("git", ["init", "--bare", "-b", "main", origin], { cwd: root });
  await runCommand("git", ["init", "-b", "main", work], { cwd: root });
  await git(work, ["config", "user.name", "Night Shift Test"]);
  await git(work, ["config", "user.email", "nightshift@example.test"]);
  writeFileSync(join(work, "README.md"), "# test repo\n");
  await git(work, ["add", "-A"]);
  await git(work, ["commit", "-m", "chore: initial commit"]);
  await git(work, ["remote", "add", "origin", origin]);
  await git(work, ["push", "-u", "origin", "main"]);
  return { origin };
}
