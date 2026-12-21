import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Config } from "./config.js";
import { createRunLogger, nightDate, type RunLogger } from "./logger.js";
import {
  loadAllResults,
  loadIssueResult,
  lockPath,
  planPath,
  readJson,
  writeJsonAtomic,
  type IssueResult,
  type NightPlan
} from "./state.js";
import { isSafeToFix, listIssuesWithTotal, normalizeIssue, type NightIssue } from "./tools/sonar.js";
import { ruleId, rulePriority } from "./rules.js";
import { writeReport, type ReportOutcome } from "./report.js";
import { runIssue } from "./workflow.js";

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Returns a release function, or null when another live process holds the lock. */
export function acquireLock(config: Config): (() => void) | null {
  const path = lockPath(config);
  if (existsSync(path)) {
    let stale = false;
    try {
      const age = Date.now() - statSync(path).mtimeMs;
      let pid = 0;
      try {
        pid = (JSON.parse(readFileSync(path, "utf8")) as { pid?: number }).pid ?? 0;
      } catch {
        pid = 0;
      }
      stale = age > config.lockStaleMs || !pid || !pidAlive(pid);
    } catch {
      stale = true;
    }
    if (!stale) return null;
    try {
      unlinkSync(path);
    } catch {
      // another process may have removed it
    }
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  return () => {
    try {
      unlinkSync(path);
    } catch {
      // already gone
    }
  };
}

/** Never pick more than about a third of the night from one rule. */
export function ruleCap(maxIssues: number): number {
  return Math.max(1, Math.floor(maxIssues / 3));
}

/**
 * Rank safe issues and apply a per-rule cap. Preferred refactoring rules (cognitive complexity and
 * nested ternaries) come first, rename-only rules last, stable within each group.
 */
export function selectIssues<T extends NightIssue>(issues: T[], maxIssues: number): T[] {
  if (maxIssues <= 0) return [];
  const cap = ruleCap(maxIssues);
  const ranked = [...issues].sort((a, b) => rulePriority(a.rule) - rulePriority(b.rule));
  const counts = new Map<string, number>();
  const selected: T[] = [];
  for (const issue of ranked) {
    if (selected.length >= maxIssues) break;
    const id = ruleId(issue.rule);
    const count = counts.get(id) ?? 0;
    if (count >= cap) continue;
    counts.set(id, count + 1);
    selected.push(issue);
  }
  return selected;
}

function ruleCounts(issues: NightIssue[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const issue of issues) {
    const id = ruleId(issue.rule);
    counts[id] = (counts[id] ?? 0) + 1;
  }
  return counts;
}

/**
 * Scan SonarQube and return tonight's plan. An existing plan is reused but refreshed: newer safe
 * issues that appeared since the last tick are appended while there is room under maxIssues.
 */
export async function planNight(
  config: Config,
  logger: RunLogger,
  date: string
): Promise<NightPlan> {
  const existing = readJson<NightPlan>(planPath(config, date));
  if (existing) return refreshPlan(config, logger, existing);

  logger.event("scout.scan.start", { date, projectKey: config.sonar.projectKey || "mock" });
  const { issues: raw, total } = await listIssuesWithTotal(config, config.maxIssues * 6);
  const excluded = new Set(config.excludeIssueKeys);
  const safe = raw
    .filter(isSafeToFix)
    .map(normalizeIssue)
    .filter((issue) => !excluded.has(issue.key));
  const selected = selectIssues(safe, config.maxIssues);

  const plan: NightPlan = {
    date,
    createdAt: new Date().toISOString(),
    baseBranch: config.github.defaultBranch,
    scanned: raw.length,
    total,
    issues: selected.map((issue) => ({ ...issue, status: "pending", attempts: 0 }))
  };
  writeJsonAtomic(planPath(config, date), plan);
  logger.event("scout.plan", {
    date,
    scanned: raw.length,
    total,
    selected: selected.length,
    ruleCap: ruleCap(config.maxIssues),
    rules: ruleCounts(selected),
    issues: selected.map((issue) => issue.key)
  });
  return plan;
}

/**
 * Refill slots that failed or were refused, without letting one bad rule consume the night.
 * A failed issue keeps its slot in the plan as history; a replacement is appended while the plan
 * is under `maxAttempts`. Rule caps count only issues still waiting, so a failed S3776 does not
 * permanently block another S3776 from being tried.
 */
async function refreshPlan(config: Config, logger: RunLogger, plan: NightPlan): Promise<NightPlan> {
  const active = plan.issues.filter((issue) => issue.status !== "done" && issue.status !== "failed");
  const room = Math.max(0, config.maxIssues - active.length);
  const attemptsLeft = Math.max(0, config.maxAttempts - plan.issues.length);
  if (room === 0 || attemptsLeft === 0) {
    logger.event("scout.refresh", {
      date: plan.date,
      scanned: plan.scanned,
      total: plan.total,
      added: 0,
      issues: [],
      full: true,
      active: active.length,
      planned: plan.issues.length,
      attemptsLeft
    });
    return plan;
  }
  try {
    const { issues: raw, total } = await listIssuesWithTotal(config, config.maxIssues * 6);
    const known = new Set(plan.issues.map((issue) => issue.key));
    const excluded = new Set(config.excludeIssueKeys);
    const fresh = raw
      .filter(isSafeToFix)
      .map(normalizeIssue)
      .filter((issue) => !known.has(issue.key) && !excluded.has(issue.key));
    const limit = Math.min(room, attemptsLeft);
    const cap = ruleCap(config.maxIssues);
    const counts = new Map<string, number>();
    for (const issue of active) {
      const id = ruleId(issue.rule);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const added: Array<NightIssue & { status: "pending"; attempts: number }> = [];
    for (const issue of [...fresh].sort((a, b) => rulePriority(a.rule) - rulePriority(b.rule))) {
      if (added.length >= limit) break;
      const id = ruleId(issue.rule);
      const count = counts.get(id) ?? 0;
      if (count >= cap) continue;
      counts.set(id, count + 1);
      added.push({ ...issue, status: "pending", attempts: 0 });
    }
    plan.scanned = raw.length;
    plan.total = total;
    if (added.length > 0) plan.issues.push(...added);
    writeJsonAtomic(planPath(config, plan.date), plan);
    logger.event("scout.refresh", {
      date: plan.date,
      scanned: raw.length,
      total,
      added: added.length,
      issues: added.map((issue) => issue.key),
      active: active.length,
      planned: plan.issues.length,
      attemptsLeft: attemptsLeft - added.length
    });
  } catch (error) {
    logger.event("scout.refresh.failed", {
      date: plan.date,
      error: error instanceof Error ? error.message : String(error)
    });
  }
  return plan;
}

/**
 * A crash leaves a `night.start` with no matching `night.finished`. A normal tick always closes
 * its own night, so this is the difference between "we were killed and came back" and "the next
 * scheduled tick skipped work that already finished earlier in the same shift".
 */
export function previousRunInterrupted(config: Config, date: string): boolean {
  const file = join(config.runsDir, `${date}.jsonl`);
  if (!existsSync(file)) return false;
  let open = false;
  for (const raw of readFileSync(file, "utf8").split("\n")) {
    if (!raw.trim()) continue;
    try {
      const event = JSON.parse(raw) as { kind?: string };
      if (event.kind === "night.start") open = true;
      else if (event.kind === "night.finished") open = false;
    } catch {
      // ignore a partial trailing line
    }
  }
  return open;
}

export interface NightOutcome {
  date: string;
  plan: NightPlan;
  results: IssueResult[];
  report: ReportOutcome;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function runNight(
  config: Config,
  date = nightDate(),
  now = new Date(),
  providedLogger?: RunLogger
): Promise<NightOutcome> {
  const logger = providedLogger ?? createRunLogger(config.runsDir, date);
  const release = acquireLock(config);
  if (!release) {
    logger.event("night.skipped", { date, reason: "lock-held" });
    throw new Error("Another Night Shift process is already running (lock held).");
  }

  try {
    const restarted = previousRunInterrupted(config, date);
    logger.event("night.start", {
      date,
      model: config.model,
      mock: config.mock,
      pid: process.pid,
      restarted
    });

    const plan = await planNight(config, logger, date);

    const finishedIssues = plan.issues.filter((issue) => issue.status === "done" || issue.status === "failed");
    const skippedFinished = finishedIssues.length;
    const pending = plan.issues.length - skippedFinished;
    const resume = skippedFinished > 0 ? { skippedFinished, restarted } : undefined;
    if (skippedFinished > 0) {
      logger.event("night.resume", {
        date,
        skippedFinished,
        skippedFinishedKeys: finishedIssues.map((issue) => issue.key),
        pending,
        budget: config.issuesPerRun,
        restarted
      });
    }

    let processed = 0;
    for (const issue of plan.issues) {
      if (issue.status === "done" || issue.status === "failed") continue;
      if (config.issuesPerRun > 0 && processed >= config.issuesPerRun) break;
      processed += 1;

      try {
        // Already published before a crash: adopt the result, never redo the work.
        const cached = loadIssueResult(config, date, issue.key);
        if (!cached) {
          issue.status = "in_progress";
          issue.attempts += 1;
          writeJsonAtomic(planPath(config, date), plan);
          try {
            await runIssue({ config, logger, date }, issue);
          } catch (error) {
            logger.event("issue.error", { issueKey: issue.key, error: String(error) });
            issue.status = "failed";
            writeJsonAtomic(planPath(config, date), plan);
            continue;
          }
        }

        const result = loadIssueResult(config, date, issue.key);
        if (result) {
          issue.result = result;
          issue.status = result.outcome === "fixed" ? "done" : "failed";
        } else {
          issue.status = "failed";
        }
        writeJsonAtomic(planPath(config, date), plan);
        logger.event("issue.final", {
          issueKey: issue.key,
          status: issue.status,
          outcome: result?.outcome ?? "error"
        });
      } finally {
        if (config.issueSpacingMs > 0) await sleep(config.issueSpacingMs);
      }
    }

    const results = loadAllResults(config, date);
    const report = await writeReport(config, logger, plan, results, resume);
    logger.event("night.finished", {
      date,
      issues: results.length,
      fixed: report.fixed,
      needsAttention: report.needsAttention
    });
    return { date, plan, results, report };
  } finally {
    release();
  }
}
