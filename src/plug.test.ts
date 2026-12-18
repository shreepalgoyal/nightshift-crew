import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "./test-utils.js";

const CLI = resolve("src/cli.ts");

function childEnv(stepMs: number): NodeJS.ProcessEnv {
  return { ...process.env, NIGHTSHIFT_DEMO_STEP_MS: String(stepMs) };
}

function spawnDemo(root: string, stepMs: number): ChildProcess {
  // Spawn node directly (tsx as a loader, not a wrapper parent process) so SIGKILL takes down
  // the whole crew process, exactly like `kill -9` on the real shift.
  return spawn(process.execPath, ["--import", "tsx", CLI, "demo", "--root", root], {
    cwd: process.cwd(),
    env: childEnv(stepMs),
    stdio: ["ignore", "pipe", "pipe"]
  });
}

function waitForExit(child: ChildProcess): Promise<number | null> {
  return new Promise((resolveExit) => {
    child.on("close", (code) => resolveExit(code));
    child.on("error", () => resolveExit(null));
  });
}

interface SavedCheckpointShape {
  checkpoint?: { phase?: string; nextNodeIds?: string[] };
}

/**
 * The pull-the-plug test, end to end: start the real CLI, SIGKILL it after the commit step,
 * start it again, and prove it resumes from the checkpoint without redoing finished work.
 */
describe("pull-the-plug recovery", () => {
  it(
    "kills the crew mid-night and resumes from the checkpoint without re-running finished issues",
    async () => {
      const root = tempDir("nightshift-plug-");
      const date = new Date().toISOString().slice(0, 10);
      const ckpt = join(root, ".omega", "nights", date, "checkpoints", "mock-issue-1.json");

      const first = spawnDemo(root, 500);
      let killed = false;
      try {
        const deadline = Date.now() + 15_000;
        while (Date.now() < deadline) {
          if (existsSync(ckpt)) {
            try {
              const saved = JSON.parse(readFileSync(ckpt, "utf8")) as SavedCheckpointShape;
              const next = saved.checkpoint?.nextNodeIds ?? [];
              if (saved.checkpoint?.phase !== "finished" && next.includes("verify")) {
                first.kill("SIGKILL");
                killed = true;
                break;
              }
            } catch {
              // checkpoint write was mid-rename; try again
            }
          }
          await new Promise((r) => setTimeout(r, 10));
        }
      } finally {
        if (!killed) first.kill("SIGKILL");
      }
      await waitForExit(first);
      expect(killed).toBe(true);

      const interrupted = JSON.parse(readFileSync(ckpt, "utf8")) as SavedCheckpointShape;
      expect(interrupted.checkpoint?.phase).not.toBe("finished");
      expect(interrupted.checkpoint?.nextNodeIds).toContain("verify");
      expect(existsSync(join(root, ".omega", "nights", date, "results", "mock-issue-1.json"))).toBe(false);

      // Second start: should resume mock-issue-1 at verify, never re-run its earlier steps.
      const second = spawnDemo(root, 0);
      const code = await waitForExit(second);
      expect(code).toBe(0);

      const runsDir = join(root, "runs");
      const logFile = readdirSync(runsDir).filter((name) => name.endsWith(".jsonl")).map((name) => join(runsDir, name)).sort()[0]!;
      const events = readFileSync(logFile, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { kind: string; issueKey?: string; superstep?: number });

      const resumes = events.filter((event) => event.kind === "issue.resume" && event.issueKey === "mock-issue-1");
      expect(resumes).toHaveLength(1);
      expect(resumes[0]!.superstep).toBe(5);

      const starts = events.filter((event) => event.kind === "issue.start" && event.issueKey === "mock-issue-1");
      expect(starts).toHaveLength(1);
      expect(events.some((event) => event.kind === "issue.start" && event.issueKey === "mock-issue-2")).toBe(true);

      // Commit step did not re-run on resume (it already ran before the crash) and all results exist.
      const gitCommits = events.filter((event) => event.kind === "git.commit" && event.issueKey === "mock-issue-1");
      expect(gitCommits.length).toBeLessThanOrEqual(1);
      for (const key of ["mock-issue-1", "mock-issue-2", "mock-issue-3"]) {
        expect(existsSync(join(root, ".omega", "nights", date, "results", `${key}.json`))).toBe(true);
      }

      const report = readFileSync(join(root, "MORNING_REPORT.md"), "utf8");
      expect(report).toContain("| Fixed with a PR ready | 2 |");
      expect(report).toContain("| Needs your attention | 1 |");
      expect(report).toContain("RESUME mock-issue-1 from superstep 5");
    },
    30_000
  );
});
