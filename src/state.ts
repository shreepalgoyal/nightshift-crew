import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Config } from "./config.js";
import type { NightIssue } from "./tools/sonar.js";

export type IssueOutcome =
  | "fixed"
  | "tirion-failed"
  | "no-change"
  | "path-refused"
  | "path-check-failed"
  | "review-rejected"
  | "tests-failed"
  | "gate-failed"
  | "uncharacterized"
  | "pr-cap-reached"
  | "error";

export interface IssueResult {
  issueKey: string;
  rule: string;
  message: string;
  file: string;
  outcome: IssueOutcome;
  branch: string;
  changedFiles: string[];
  testsOk: boolean;
  testsRan?: boolean;
  gateStatus: string;
  prUrl: string | null;
  review: string;
  note: string;
  characterization?: {
    files: string[];
    note: string;
  };
  tirion: {
    ok: boolean;
    exitCode: number | null;
    outcome: string;
    sessionId: string;
    durationMs: number;
    finalText: string;
  } | null;
  at: string;
}

export type IssueStatus = "pending" | "in_progress" | "done" | "failed";

export interface PlanIssue extends NightIssue {
  status: IssueStatus;
  attempts: number;
  result?: IssueResult;
}

export interface NightPlan {
  date: string;
  createdAt: string;
  baseBranch: string;
  scanned: number;
  total?: number;
  issues: PlanIssue[];
}

export function nightDir(config: Config, date: string): string {
  return join(config.stateDir, "nights", date);
}

export function planPath(config: Config, date: string): string {
  return join(nightDir(config, date), "plan.json");
}

export function safeKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9_-]+/g, "_");
}

export function checkpointPath(config: Config, date: string, issueKey: string): string {
  return join(nightDir(config, date), "checkpoints", `${safeKey(issueKey)}.json`);
}

export function resultPath(config: Config, date: string, issueKey: string): string {
  return join(nightDir(config, date), "results", `${safeKey(issueKey)}.json`);
}

export function reportPath(config: Config): string {
  return join(config.repoRoot, "MORNING_REPORT.md");
}

export function lockPath(config: Config): string {
  return join(config.stateDir, "night.lock");
}

export function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
}

export function readJson<T>(path: string): T | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return undefined;
  }
}

export function saveIssueResult(config: Config, date: string, result: IssueResult): void {
  writeJsonAtomic(resultPath(config, date, result.issueKey), result);
}

export function loadIssueResult(config: Config, date: string, issueKey: string): IssueResult | undefined {
  return readJson<IssueResult>(resultPath(config, date, issueKey));
}

export function loadAllResults(config: Config, date: string): IssueResult[] {
  const dir = join(nightDir(config, date), "results");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => readJson<IssueResult>(join(dir, name)))
    .filter((result): result is IssueResult => Boolean(result))
    .sort((a, b) => a.at.localeCompare(b.at));
}
