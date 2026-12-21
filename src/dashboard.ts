import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { IssueResult, NightPlan } from "./state.js";

export const DEFAULT_REPO_URL = "https://github.com/shreepalgoyal/nightshift-crew";
export const DEFAULT_SONAR_URL = "https://sonarqube.us/project/overview?id=shreepalgoyal_nightshift-crew";
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const OLD_REVIEW_CAP = 12_000;

export interface DashboardEvent {
  at: string;
  kind: string;
  tickAt?: string;
  [key: string]: unknown;
}

export interface DashboardCheckpoint {
  savedAt?: string;
  workflowRunId?: string;
  checkpoint?: {
    superstep?: number;
    phase?: string;
    state?: {
      input?: { key?: string };
      nodes?: Record<string, { content?: { diff?: string } }>;
    };
  };
}

export interface DashboardNightData {
  date: string;
  events: DashboardEvent[];
  plan?: NightPlan;
  results: IssueResult[];
  checkpoints: Record<string, DashboardCheckpoint>;
  hasMorningReport: boolean;
  hasReadme: boolean;
}

export type ReviewerVerdictKind = "APPROVE" | "REJECT" | "UNKNOWN";

export interface ReviewerVerdict {
  verdict: ReviewerVerdictKind;
  text: string;
  reason: string;
}

export interface NightSummary {
  startedAt: string;
  endedAt: string;
  durationMs: number;
  stopReason: string;
  ticks: number;
  ran: number;
  idle: number;
  errors: number;
  scanned: number;
  total?: number;
  planned: number;
  attempted: number;
  prsOpened: number;
  ready: number;
  draftRefused: number;
  noPr: number;
  fixed: number;
  needsAttention: number;
  merged: number;
  reviewerApprove: number;
  reviewerReject: number;
  reviewerCalls: number;
  reviewerCostUsd: number;
}

export interface NightResumeInfo {
  at: string;
  skippedFinished: number;
  pending: number;
  restarted: boolean;
}

export interface IssueResumeInfo {
  at: string;
  issueKey: string;
  superstep: number;
  completed: string[];
  next: string[];
}

export interface TimelineTick {
  kind: "work" | "idle";
  at: string;
  tickAt?: string;
  issueKey?: string;
  rule?: string;
  file?: string;
  message?: string;
  planPosition?: number;
  tirionDurationMs?: number | null;
  characterizeDurationMs?: number | null;
  reviewerVerdict?: ReviewerVerdictKind;
  reviewerText?: string;
  gateStatus?: string;
  sonarAfter?: string;
  prUrl?: string | null;
  prNumber?: number | null;
  outcome?: string;
  outcomeLabel?: string;
  interrupted?: boolean;
  nightResume?: NightResumeInfo;
  issueResume?: IssueResumeInfo;
  idleCount?: number;
}

export interface PrCard {
  issueKey: string;
  prNumber: number | null;
  prUrl: string;
  ready: boolean;
  topReady: boolean;
  stateLabel: string;
  branch: string;
  rule: string;
  ruleShort: string;
  file: string;
  message: string;
  gateStatus: string;
  sonarAfter: string | null;
  reviewerVerdict: ReviewerVerdictKind;
  reviewerText: string;
  reviewerReason: string;
  reviewInputChars: number | null;
  reviewInputTruncated: boolean;
  changedFileCount: number;
  changedFiles: string[];
  characterizationFiles: string[];
  characterizationNote: string;
  tirionDurationMs: number | null;
  tirionSessionId: string;
  tirionSummary: string;
  note: string;
  honestCallout: string;
}

export interface NeedsHumanItem {
  issueKey: string;
  rule: string;
  ruleShort: string;
  file: string;
  message: string;
  outcome: string;
  outcomeLabel: string;
  reason: string;
  branch: string;
  draftPrUrl: string | null;
  gateStatus: string;
  testsStatus: "not run" | "passed" | "failed";
  reviewerVerdict: ReviewerVerdictKind;
  reviewerText: string;
  characterizationFiles: string[];
  characterizationNote: string;
  nextStep: string;
}

export interface ResumeEvidence {
  cleanSpan?: {
    startedAt: string;
    endedAt: string;
    durationMs: number;
    reason: string;
    errors: number;
    ticks: number;
    ran: number;
    idle: number;
  };
  restarted: Array<{
    at: string;
    skippedFinished: number;
    pending: number;
    issueResumes: IssueResumeInfo[];
  }>;
  repeatedInFlight: Array<{ issueKey: string; fixStarts: number }>;
  withinShiftSkips: number;
}

export interface EvidenceLinks {
  rawLog: string;
  plan: string;
  results: string;
  checkpoints: string;
  morningReport?: string;
  readme?: string;
  overnightRun?: string;
  plugTest: string;
}

export interface ExternalSpendNote {
  amountUsd: number;
  label: string;
  source: string;
  sourceUrl: string;
}

export interface NightModel {
  date: string;
  baseBranch: string;
  scanned: number;
  total?: number;
  planned: number;
  summary: NightSummary;
  timeline: TimelineTick[];
  prCards: PrCard[];
  needsHuman: NeedsHumanItem[];
  resume: ResumeEvidence;
  reviewerCostUsd: number;
  reviewerCalls: number;
  externalSpend?: ExternalSpendNote;
  evidence: EvidenceLinks;
}

export interface DashboardModel {
  nights: NightModel[];
  defaultDate: string;
  repoUrl: string;
  repoName: string;
}

export interface DashboardOptions {
  defaultDate?: string;
  repoUrl?: string;
}

const OUTCOME_LABEL: Record<string, string> = {
  fixed: "PR opened and ready",
  "tirion-failed": "Tirion could not finish the fix",
  "no-change": "Tirion made no change",
  "path-refused": "Refused: protected path in diff",
  "path-check-failed": "Path guard failed: could not check diff",
  "review-rejected": "Reviewer rejected the diff",
  "tests-failed": "Tests failed",
  "gate-failed": "SonarQube quality gate failed",
  uncharacterized: "Test does not exercise the change",
  "pr-cap-reached": "Nightly PR cap reached",
  error: "Error while publishing",
  interrupted: "Interrupted mid-fix (process killed)"
};

const NEXT_STEP: Record<string, string> = {
  "review-rejected": "Read the Reviewer's reason, inspect the draft PR, and either fix the diff or close the PR.",
  "tirion-failed": "Inspect the branch. Tests were not run; re-run verification or finish the fix by hand.",
  "no-change": "Tirion made no change. Inspect the issue and try a manual fix.",
  "path-refused": "A protected path appeared in the diff. Inspect the branch before deciding whether to keep it.",
  "path-check-failed": "The path guard could not read the git diff and failed closed. Re-run verification or inspect the branch.",
  "tests-failed": "Inspect the failing tests on the branch and fix the code or the tests.",
  "gate-failed": "Open the draft PR, read the failing SonarQube gate conditions, and address the metric.",
  uncharacterized: "Add tests that exercise the changed lines, then re-run verification. The branch is left for review.",
  "pr-cap-reached": "The nightly PR budget was reached. Carry this issue to the next night.",
  error: "Check the run log for this issue and retry."
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function readText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function readJsonSafe<T>(path: string): T | undefined {
  const text = readText(path);
  if (!text) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

function readEvents(path: string): DashboardEvent[] {
  const events: DashboardEvent[] = [];
  for (const raw of readText(path).split("\n")) {
    if (!raw.trim()) continue;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (isRecord(parsed) && typeof parsed.at === "string" && typeof parsed.kind === "string") {
        events.push(parsed as DashboardEvent);
      }
    } catch {
      // Ignore a partial trailing line in an append-only log.
    }
  }
  return events;
}

/** Read only the committed run artifacts; never reads .env, never touches the network. */
export function loadDashboardData(runsDir: string, dates?: string[]): DashboardNightData[] {
  const discovered = new Set<string>();
  if (existsSync(runsDir)) {
    for (const entry of readdirSync(runsDir, { withFileTypes: true })) {
      if (
        entry.isDirectory() &&
        ISO_DATE.test(entry.name) &&
        (existsSync(join(runsDir, entry.name, "plan.json")) ||
          existsSync(join(runsDir, entry.name, "results")) ||
          existsSync(join(runsDir, entry.name, "checkpoints")))
      ) {
        discovered.add(entry.name);
      }
    }
  }
  const wanted =
    dates && dates.length > 0
      ? [...new Set(dates)].sort((a, b) => a.localeCompare(b))
      : [...discovered].sort((a, b) => a.localeCompare(b));
  return wanted.map((date) => {
    const dir = join(runsDir, date);
    const plan = readJsonSafe<NightPlan>(join(dir, "plan.json"));
    const resultsDir = join(dir, "results");
    let results: IssueResult[] = [];
    if (existsSync(resultsDir)) {
      results = readdirSync(resultsDir)
        .filter((name) => name.endsWith(".json"))
        .map((name) => readJsonSafe<IssueResult>(join(resultsDir, name)))
        .filter((result): result is IssueResult => Boolean(result));
    }
    if (results.length === 0 && plan) {
      results = plan.issues.map((issue) => issue.result).filter((result): result is IssueResult => Boolean(result));
    }
    const checkpoints: Record<string, DashboardCheckpoint> = {};
    const checkpointsDir = join(dir, "checkpoints");
    if (existsSync(checkpointsDir)) {
      for (const name of readdirSync(checkpointsDir).filter((entry) => entry.endsWith(".json")).sort()) {
        const checkpoint = readJsonSafe<DashboardCheckpoint>(join(checkpointsDir, name));
        if (!checkpoint) continue;
        const key = checkpoint.checkpoint?.state?.input?.key || name.slice(0, -5);
        checkpoints[key] = checkpoint;
      }
    }
    return {
      date,
      events: readEvents(join(runsDir, `${date}.jsonl`)),
      plan,
      results: orderResults(results, plan),
      checkpoints,
      hasMorningReport: existsSync(join(dir, "MORNING_REPORT.md")),
      hasReadme: existsSync(join(dir, "README.md"))
    };
  });
}

function orderResults(results: IssueResult[], plan?: NightPlan): IssueResult[] {
  const order = new Map<string, number>();
  plan?.issues.forEach((issue, index) => order.set(issue.key, index));
  return [...results].sort((a, b) => {
    const ai = order.get(a.issueKey);
    const bi = order.get(b.issueKey);
    if (ai !== undefined && bi !== undefined && ai !== bi) return ai - bi;
    if (ai !== undefined && bi === undefined) return -1;
    if (ai === undefined && bi !== undefined) return 1;
    return a.at.localeCompare(b.at) || a.issueKey.localeCompare(b.issueKey);
  });
}

export function shortRule(rule: string): string {
  const colon = rule.lastIndexOf(":");
  return colon >= 0 ? rule.slice(colon + 1) : rule;
}

export function parseVerdict(review: string): ReviewerVerdict {
  const text = asString(review).trim();
  const match = /^[\s*_`#>~-]*(APPROVE|REJECT)\b/i.exec(text);
  if (!match) return { verdict: "UNKNOWN", text, reason: "" };
  const verdict = match[1]!.toUpperCase() as "APPROVE" | "REJECT";
  if (verdict === "APPROVE") return { verdict, text, reason: "" };
  const reason = text.slice(match[0].length).replace(/^[\s*_`#:—–-]+/, "").trim();
  return { verdict, text, reason: reason || text };
}

export function redactText(input: unknown): string {
  return asString(input)
    .replace(/\/Users\/[^/\s\\"'`]+/g, "<local>")
    .replace(/\/home\/[^/\s\\"'`]+/g, "<local>")
    .replace(/\/private\/var\/[^\s"'`<>]+/g, "<local>")
    .replace(/[A-Za-z]:\\Users\\[^\\\s"'`]+/g, "<local>")
    .replace(/https?:\/\/[^\s"'<>]*(?:hooks\.slack\.com|discord(?:app)?\.com\/api\/webhooks)[^\s"'<>]*/gi, "<redacted-webhook>")
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{12,}\b/g, "<redacted-token>")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{12,}\b/g, "<redacted-token>")
    .replace(/\bsk-[A-Za-z0-9_-]{10,}\b/g, "<redacted-token>")
    .replace(/\bsqu_[A-Za-z0-9_-]{8,}\b/g, "<redacted-token>")
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{8,}\b/g, "<redacted-token>");
}

export function escapeHtml(value: unknown): string {
  return redactText(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeUrl(value: unknown): string {
  const url = asString(value).trim();
  return /^https?:\/\/[^\s"'<>]+$/i.test(url) ? redactText(url) : "#";
}

const UNSAFE_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  { name: "absolute home path", pattern: /\/Users\/[A-Za-z0-9._-]+/ },
  { name: "absolute home path", pattern: /\/home\/[A-Za-z0-9._-]+/ },
  { name: "private temp path", pattern: /\/private\/var\// },
  { name: "Windows home path", pattern: /[A-Za-z]:\\Users\\/ },
  { name: "Slack webhook URL", pattern: /hooks\.slack\.com\/services\// },
  { name: "Discord webhook URL", pattern: /discord(?:app)?\.com\/api\/webhooks\// },
  { name: "GitHub token", pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/ },
  { name: "GitHub fine-grained token", pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}/ },
  { name: "API key", pattern: /\bsk-[A-Za-z0-9_-]{12,}/ },
  { name: "Sonar token", pattern: /\bsqu_[A-Za-z0-9_-]{10,}/ },
  { name: "Slack token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ }
];

/** Fail closed if a generated dashboard ever contains a path or secret-like string. */
export function assertSafeDashboardHtml(html: string): void {
  for (const { name, pattern } of UNSAFE_PATTERNS) {
    if (pattern.test(html)) throw new Error(`Dashboard output contains a sensitive pattern (${name})`);
  }
}

function numberFromPrUrl(url: string): number | null {
  const match = /\/pull\/(\d+)(?:$|[/?#])/.exec(url);
  return match ? Number(match[1]) : null;
}

function shortTime(iso: string): string {
  if (!iso) return "—";
  return `${iso.slice(11, 19)} UTC`;
}

function longTime(iso: string): string {
  if (!iso) return "—";
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
}

function humanDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  if (ms >= 3_600_000) return `${(ms / 3_600_000).toFixed(2)} h`;
  if (ms >= 60_000) return `${(ms / 60_000).toFixed(1)}m`;
  if (ms >= 1_000) return `${(ms / 1_000).toFixed(1)}s`;
  return `${Math.round(ms)}ms`;
}

function usd(value: number): string {
  return `$${value.toFixed(6)}`;
}

function testsStatus(result: IssueResult): "not run" | "passed" | "failed" {
  if (result.testsRan === false) return "not run";
  if (result.testsRan === true) return result.testsOk ? "passed" : "failed";
  if (result.testsOk === false && result.gateStatus === "NOT_RUN" && result.tirion?.ok === false) return "not run";
  return result.testsOk ? "passed" : "failed";
}

function reviewInputChars(checkpoint: DashboardCheckpoint | undefined): number | null {
  if (!checkpoint) return null;
  const diff = checkpoint.checkpoint?.state?.nodes?.diff?.content?.diff;
  return typeof diff === "string" ? diff.length : null;
}

function buildTimeline(
  data: DashboardNightData,
  resultsByKey: Map<string, IssueResult>,
  planByKey: Map<string, { issue: NightPlan["issues"][number]; position: number }>
): { ticks: TimelineTick[]; idleCount: number } {
  const events = data.events;
  const groups: DashboardEvent[][] = [];
  const hasTickAt = events.some((event) => typeof event.tickAt === "string" && event.tickAt);
  if (hasTickAt) {
    const byTick = new Map<string, DashboardEvent[]>();
    for (const event of events) {
      if (!event.tickAt) continue;
      const existing = byTick.get(event.tickAt);
      if (existing) existing.push(event);
      else byTick.set(event.tickAt, [event]);
    }
    groups.push(...byTick.values());
  } else {
    let current: DashboardEvent[] | null = null;
    for (const event of events) {
      const restartedStart = event.kind === "night.start" && event.restarted === true;
      const currentHasIssue = Boolean(
        current?.some((entry) => entry.kind === "issue.start" || entry.kind === "issue.resume")
      );
      const startsGroup =
        event.kind === "issue.start" || restartedStart || (event.kind === "issue.resume" && currentHasIssue);
      if (startsGroup) {
        if (current) groups.push(current);
        current = [event];
      } else if (current) {
        current.push(event);
      }
    }
    if (current) groups.push(current);
  }

  let idleCount = 0;
  const ticks: TimelineTick[] = [];
  for (const group of groups) {
    const issueRelated = group.some((event) =>
      ["issue.start", "issue.resume", "issue.published", "issue.final", "tirion.fix.done", "verify.done", "reviewer.call"].includes(event.kind)
    );
    if (!issueRelated) {
      idleCount += group.filter((event) => event.kind === "tick.idle").length;
      continue;
    }
    const tick = buildTick(group, resultsByKey, planByKey);
    if (tick) ticks.push(tick);
  }
  return { ticks, idleCount };
}

function buildTick(
  group: DashboardEvent[],
  resultsByKey: Map<string, IssueResult>,
  planByKey: Map<string, { issue: NightPlan["issues"][number]; position: number }>
): TimelineTick | null {
  const find = (kind: string) => group.find((event) => event.kind === kind);
  const issueEvent =
    find("issue.start") ?? find("issue.resume") ?? group.find((event) => typeof event.issueKey === "string");
  const issueKey = asString(issueEvent?.issueKey) || undefined;
  if (!issueKey && !find("issue.published")) return null;
  const key = issueKey ?? asString(find("issue.published")?.issueKey);
  const result = resultsByKey.get(key);
  const planned = planByKey.get(key);
  const published = find("issue.published");
  const final = find("issue.final");
  const fixDone = find("tirion.fix.done");
  const characterizeDone = find("tirion.characterize.done");
  const verifyDone = find("verify.done");
  const verifySkipped = find("verify.skipped");
  const verifyUncharacterized = find("verify.uncharacterized");
  const sonarAfter = find("verify.sonar_after");
  const draft = find("pr.draft");
  const nightResumeEvent = find("night.resume");
  const issueResumeEvent = find("issue.resume");
  const reviewerCalled = Boolean(find("reviewer.call") ?? find("reviewer.done"));
  const verdict = reviewerCalled && result ? parseVerdict(result.review) : undefined;
  const prUrl = asString(draft?.prUrl) || asString(published?.prUrl) || null;
  const outcome = asString(published?.outcome) || asString(final?.outcome) || "interrupted";
  const firstAt = asString(group[0]?.tickAt) || asString(group[0]?.at);
  const gateStatus =
    asString(verifyDone?.gateStatus) ||
    (verifySkipped || verifyUncharacterized ? "NOT_RUN" : "") ||
    (published ? asString(published.gateStatus) : "") ||
    undefined;
  const tick: TimelineTick = {
    kind: "work",
    at: firstAt,
    tickAt: asString(group[0]?.tickAt) || undefined,
    issueKey: key || undefined,
    rule: planned?.issue.rule ?? result?.rule ?? asString(find("issue.start")?.rule),
    file: planned?.issue.file ?? result?.file ?? asString(find("issue.start")?.file),
    message: planned?.issue.message ?? result?.message ?? "",
    planPosition: planned?.position,
    tirionDurationMs: asNumber(fixDone?.durationMs) ?? null,
    characterizeDurationMs: asNumber(characterizeDone?.durationMs) ?? null,
    reviewerVerdict: verdict?.verdict,
    reviewerText: verdict?.text ?? "",
    gateStatus,
    sonarAfter: asString(sonarAfter?.sonarAfter) || asString(verifyDone?.sonarAfter) || undefined,
    prUrl,
    prNumber: draft ? asNumber(draft.number) ?? numberFromPrUrl(prUrl ?? "") : numberFromPrUrl(prUrl ?? ""),
    outcome,
    outcomeLabel: OUTCOME_LABEL[outcome] ?? outcome,
    interrupted: outcome === "interrupted"
  };
  if (nightResumeEvent) {
    tick.nightResume = {
      at: asString(nightResumeEvent.at),
      skippedFinished: asNumber(nightResumeEvent.skippedFinished) ?? 0,
      pending: asNumber(nightResumeEvent.pending) ?? 0,
      restarted: nightResumeEvent.restarted === true
    };
  }
  if (issueResumeEvent) {
    tick.issueResume = {
      at: asString(issueResumeEvent.at),
      issueKey: asString(issueResumeEvent.issueKey),
      superstep: asNumber(issueResumeEvent.superstep) ?? 0,
      completed: asStringArray(issueResumeEvent.completed),
      next: asStringArray(issueResumeEvent.next)
    };
  }
  return tick;
}

function buildResumeEvidence(events: DashboardEvent[]): ResumeEvidence {
  const shiftStart = events.find((event) => event.kind === "shift.start");
  const shiftStop = events.find((event) => event.kind === "shift.stop");
  const restartedEvents = events.filter((event) => event.kind === "night.resume" && event.restarted === true);
  const issueResumes: IssueResumeInfo[] = events
    .filter((event) => event.kind === "issue.resume")
    .map((event) => ({
      at: asString(event.at),
      issueKey: asString(event.issueKey),
      superstep: asNumber(event.superstep) ?? 0,
      completed: asStringArray(event.completed),
      next: asStringArray(event.next)
    }));
  const cleanSpan =
    shiftStart && shiftStop && restartedEvents.length === 0
      ? {
          startedAt: asString(shiftStart.at),
          endedAt: asString(shiftStop.at),
          durationMs: asNumber(shiftStop.durationMs) ?? 0,
          reason: asString(shiftStop.reason) || "done",
          errors: asNumber(shiftStop.errors) ?? 0,
          ticks: asNumber(shiftStop.ticks) ?? 0,
          ran: asNumber(shiftStop.ran) ?? 0,
          idle: asNumber(shiftStop.idle) ?? 0
        }
      : undefined;
  const restarted = restartedEvents.map((event, index) => {
    const at = asString(event.at);
    const nextRestartAt = index + 1 < restartedEvents.length ? asString(restartedEvents[index + 1]?.at) : "";
    return {
      at,
      skippedFinished: asNumber(event.skippedFinished) ?? 0,
      pending: asNumber(event.pending) ?? 0,
      issueResumes: issueResumes.filter((resume) => resume.at >= at && (!nextRestartAt || resume.at < nextRestartAt))
    };
  });
  const fixStarts = new Map<string, number>();
  for (const event of events) {
    if (event.kind !== "tirion.fix.start") continue;
    const key = asString(event.issueKey);
    if (key) fixStarts.set(key, (fixStarts.get(key) ?? 0) + 1);
  }
  const resumedKeys = new Set(issueResumes.map((resume) => resume.issueKey));
  const repeatedInFlight =
    restarted.length > 0
      ? [...fixStarts.entries()]
          .filter(([key, count]) => count > 1 && (resumedKeys.has(key) || restarted.length > 0))
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([issueKey, fixStartsCount]) => ({ issueKey, fixStarts: fixStartsCount }))
      : [];
  const withinShiftSkips = events.filter((event) => event.kind === "night.resume" && event.restarted !== true).length;
  return { cleanSpan, restarted, repeatedInFlight, withinShiftSkips };
}

function nextStepFor(outcome: string): string {
  return NEXT_STEP[outcome] ?? "Inspect the branch and the raw run log for this issue.";
}

function trimTrailingSlashes(url: string): string {
  let trimmed = url;
  while (trimmed.endsWith("/")) trimmed = trimmed.slice(0, -1);
  return trimmed;
}

export function buildNightModel(data: DashboardNightData, options: DashboardOptions = {}): NightModel {
  const repoUrl = trimTrailingSlashes(options.repoUrl ?? DEFAULT_REPO_URL);
  const events = data.events;
  const results = orderResults(data.results, data.plan);
  const resultsByKey = new Map(results.map((result) => [result.issueKey, result]));
  const planByKey = new Map<string, { issue: NightPlan["issues"][number]; position: number }>();
  data.plan?.issues.forEach((issue, index) => planByKey.set(issue.key, { issue, position: index + 1 }));

  const draftByKey = new Map<string, { prUrl: string; number: number | null }>();
  for (const event of events) {
    if (event.kind !== "pr.draft") continue;
    const key = asString(event.issueKey);
    const prUrl = asString(event.prUrl);
    if (!key || !prUrl) continue;
    draftByKey.set(key, { prUrl, number: asNumber(event.number) ?? numberFromPrUrl(prUrl) });
  }
  const verifyByKey = new Map<string, { sonarAfter?: string; gateStatus?: string }>();
  for (const event of events) {
    if (event.kind !== "verify.sonar_after" && event.kind !== "verify.done") continue;
    const key = asString(event.issueKey);
    if (!key) continue;
    const current = verifyByKey.get(key) ?? {};
    const sonarAfter = asString(event.sonarAfter);
    const gateStatus = asString(event.gateStatus);
    verifyByKey.set(key, {
      sonarAfter: sonarAfter || current.sonarAfter,
      gateStatus: gateStatus || current.gateStatus
    });
  }
  const reviewerDiffByKey = new Map<string, DashboardEvent>();
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]!;
    if (event.kind !== "reviewer.diff") continue;
    const nextStart = events.slice(index + 1).find((candidate) => candidate.kind === "reviewer.start" && asString(candidate.issueKey));
    const key = asString(nextStart?.issueKey);
    if (key) reviewerDiffByKey.set(key, event);
  }
  const charFilesByKey = new Map<string, string[]>();
  for (const event of events) {
    if (event.kind !== "characterization.commit") continue;
    const key = asString(event.issueKey);
    const files = asStringArray(event.files);
    if (key && files.length > 0) charFilesByKey.set(key, files);
  }

  const { ticks: workTicks, idleCount } = buildTimeline(data, resultsByKey, planByKey);
  const timeline: TimelineTick[] = [...workTicks];
  if (idleCount > 0) {
    const idleEvent = events.find((event) => event.kind === "tick.idle");
    timeline.push({
      kind: "idle",
      at: asString(idleEvent?.at),
      idleCount
    });
  }

  const shiftStart = events.find((event) => event.kind === "shift.start");
  const shiftStop = events.find((event) => event.kind === "shift.stop");
  const startedAt = asString(shiftStart?.at) || asString(events[0]?.at) || data.plan?.createdAt || "";
  const endedAt = asString(shiftStop?.at) || asString(events[events.length - 1]?.at) || "";
  const spanMs = startedAt && endedAt ? Math.max(0, Date.parse(endedAt) - Date.parse(startedAt)) : 0;
  const durationMs = asNumber(shiftStop?.durationMs) ?? (Number.isFinite(spanMs) ? spanMs : 0);

  let reviewerCostUsd = 0;
  let reviewerCalls = 0;
  for (const event of events) {
    if (event.kind !== "reviewer.call") continue;
    reviewerCalls += 1;
    const usage = isRecord(event.usage) ? event.usage : undefined;
    const cost = asNumber(usage?.providerReportedCost);
    if (cost !== undefined) reviewerCostUsd += cost;
  }
  const prUrls = new Set<string>();
  for (const event of events) {
    if (event.kind === "pr.draft" && asString(event.prUrl)) prUrls.add(asString(event.prUrl));
  }
  for (const result of results) {
    if (result.prUrl) prUrls.add(result.prUrl);
  }
  const verdicts = results.map((result) => parseVerdict(result.review).verdict);
  const scanned = data.plan?.scanned ?? asNumber(events.find((event) => event.kind === "scout.plan")?.scanned) ?? 0;
  const planned = data.plan?.issues.length ?? asNumber(events.find((event) => event.kind === "scout.plan")?.selected) ?? 0;
  const total = data.plan?.total ?? asNumber(events.find((event) => event.kind === "scout.plan")?.total);
  const fixed = results.filter((result) => result.outcome === "fixed").length;
  const needsAttention = results.filter((result) => result.outcome !== "fixed").length;
  const draftRefused = results.filter((result) => result.outcome === "review-rejected").length;
  const summary: NightSummary = {
    startedAt,
    endedAt,
    durationMs,
    stopReason: asString(shiftStop?.reason) || (events.some((event) => event.kind === "night.resume" && event.restarted === true) ? "pull-the-plug test" : "run"),
    ticks: asNumber(shiftStop?.ticks) ?? workTicks.length + idleCount,
    ran: asNumber(shiftStop?.ran) ?? workTicks.length,
    idle: asNumber(shiftStop?.idle) ?? idleCount,
    errors: asNumber(shiftStop?.errors) ?? 0,
    scanned,
    total,
    planned,
    attempted: results.length,
    prsOpened: prUrls.size,
    ready: fixed,
    draftRefused,
    noPr: Math.max(0, results.length - prUrls.size),
    fixed,
    needsAttention,
    merged: 0,
    reviewerApprove: verdicts.filter((verdict) => verdict === "APPROVE").length,
    reviewerReject: verdicts.filter((verdict) => verdict === "REJECT").length,
    reviewerCalls,
    reviewerCostUsd
  };

  const prCards: PrCard[] = [];
  for (const result of results) {
    const draft = draftByKey.get(result.issueKey);
    const prUrl = result.prUrl || draft?.prUrl || "";
    if (!prUrl) continue;
    const verdict = parseVerdict(result.review);
    const verify = verifyByKey.get(result.issueKey);
    const checkpointChars = reviewInputChars(data.checkpoints[result.issueKey]);
    const reviewerDiff = reviewerDiffByKey.get(result.issueKey);
    const truncated =
      reviewerDiff?.truncated === true ||
      checkpointChars === OLD_REVIEW_CAP ||
      (checkpointChars !== null &&
        checkpointChars >= OLD_REVIEW_CAP &&
        verdict.verdict === "REJECT" &&
        /only characterization|no pending fix|truncat/i.test(verdict.text));
    const gateStatus = result.gateStatus || verify?.gateStatus || "NOT_RUN";
    const sonarAfter = verify?.sonarAfter || null;
    const characterizationFiles =
      result.characterization?.files && result.characterization.files.length > 0
        ? result.characterization.files
        : charFilesByKey.get(result.issueKey) ?? [];
    const callouts: string[] = [];
    if (truncated) {
      callouts.push(
        "Review input was cut at the old 12,000-character cap before the fix reached the Reviewer; the fix-first 32,000-character budget was added after the run."
      );
    }
    if (verdict.verdict === "REJECT" && gateStatus === "OK" && sonarAfter === "clear") {
      callouts.push("Gate OK and the rule is gone, but the Reviewer rejected this diff. The scanner is not the only judge.");
    }
    prCards.push({
      issueKey: result.issueKey,
      prNumber: numberFromPrUrl(prUrl) ?? draft?.number ?? null,
      prUrl,
      ready: result.outcome === "fixed",
      topReady: false,
      stateLabel:
        result.outcome === "fixed"
          ? "Ready for review"
          : result.outcome === "review-rejected"
            ? "Draft — Reviewer rejected"
            : "Draft — not ready",
      branch: result.branch,
      rule: result.rule,
      ruleShort: shortRule(result.rule),
      file: result.file,
      message: result.message,
      gateStatus,
      sonarAfter,
      reviewerVerdict: verdict.verdict,
      reviewerText: verdict.text,
      reviewerReason: verdict.reason,
      reviewInputChars: checkpointChars,
      reviewInputTruncated: truncated,
      changedFileCount: result.changedFiles.length,
      changedFiles: result.changedFiles,
      characterizationFiles,
      characterizationNote: result.characterization?.note ?? "",
      tirionDurationMs: result.tirion?.durationMs ?? null,
      tirionSessionId: result.tirion?.sessionId ?? "",
      tirionSummary: result.tirion?.finalText ?? "",
      note: result.note,
      honestCallout: callouts.join(" ")
    });
  }
  let topMarked = 0;
  for (const card of prCards) {
    if (card.ready && topMarked < 3) {
      card.topReady = true;
      topMarked += 1;
    }
  }

  const needsHuman: NeedsHumanItem[] = results
    .filter((result) => result.outcome !== "fixed")
    .map((result) => {
      const verdict = parseVerdict(result.review);
      const draft = draftByKey.get(result.issueKey);
      const characterizationFiles =
        result.characterization?.files && result.characterization.files.length > 0
          ? result.characterization.files
          : charFilesByKey.get(result.issueKey) ?? [];
      const reason =
        result.outcome === "review-rejected"
          ? verdict.reason || result.note || verdict.text
          : result.note || OUTCOME_LABEL[result.outcome] || result.outcome;
      return {
        issueKey: result.issueKey,
        rule: result.rule,
        ruleShort: shortRule(result.rule),
        file: result.file,
        message: result.message,
        outcome: result.outcome,
        outcomeLabel: OUTCOME_LABEL[result.outcome] ?? result.outcome,
        reason,
        branch: result.branch,
        draftPrUrl: result.prUrl || draft?.prUrl || null,
        gateStatus: result.gateStatus,
        testsStatus: testsStatus(result),
        reviewerVerdict: verdict.verdict,
        reviewerText: verdict.text,
        characterizationFiles,
        characterizationNote: result.characterization?.note ?? "",
        nextStep: nextStepFor(result.outcome)
      };
    });

  const externalSpend: ExternalSpendNote | undefined =
    data.date === "2026-12-21"
      ? {
          amountUsd: 0.056,
          label:
            "OpenRouter overnight spend ~$0.056 (total $0.089320 after the shift minus $0.033279 before). Measured externally; never calculated from tokens.",
          source: "docs/OVERNIGHT_RUN.md",
          sourceUrl: `${repoUrl}/blob/main/docs/OVERNIGHT_RUN.md`
        }
      : undefined;

  const evidence: EvidenceLinks = {
    rawLog: `${repoUrl}/blob/main/runs/${data.date}.jsonl`,
    plan: `${repoUrl}/blob/main/runs/${data.date}/plan.json`,
    results: `${repoUrl}/tree/main/runs/${data.date}/results`,
    checkpoints: `${repoUrl}/tree/main/runs/${data.date}/checkpoints`,
    morningReport: data.hasMorningReport ? `${repoUrl}/blob/main/runs/${data.date}/MORNING_REPORT.md` : undefined,
    readme: data.hasReadme ? `${repoUrl}/blob/main/runs/${data.date}/README.md` : undefined,
    overnightRun: data.date === "2026-12-21" ? `${repoUrl}/blob/main/docs/OVERNIGHT_RUN.md` : undefined,
    plugTest: `${repoUrl}/blob/main/docs/PLUG_TEST.md`
  };

  return {
    date: data.date,
    baseBranch: data.plan?.baseBranch ?? "",
    scanned,
    total,
    planned,
    summary,
    timeline,
    prCards,
    needsHuman,
    resume: buildResumeEvidence(events),
    reviewerCostUsd,
    reviewerCalls,
    externalSpend,
    evidence
  };
}

export function buildDashboardModel(data: DashboardNightData[], options: DashboardOptions = {}): DashboardModel {
  const repoUrl = trimTrailingSlashes(options.repoUrl ?? DEFAULT_REPO_URL);
  const nights = [...data].sort((a, b) => a.date.localeCompare(b.date)).map((night) => buildNightModel(night, { repoUrl }));
  if (nights.length === 0) throw new Error("No night artifacts found to build a dashboard from");
  const dates = new Set(nights.map((night) => night.date));
  const defaultDate =
    options.defaultDate && dates.has(options.defaultDate)
      ? options.defaultDate
      : dates.has("2026-12-21")
        ? "2026-12-21"
        : nights[nights.length - 1]!.date;
  const repoName = repoUrl.replace(/^https?:\/\/github\.com\//, "");
  return { nights, defaultDate, repoUrl, repoName };
}

function icon(name: string, className = "icon"): string {
  return `<svg class="${className}" aria-hidden="true" focusable="false"><use href="#${name}"></use></svg>`;
}

function badge(text: string, tone = "neutral", iconName?: string): string {
  return `<span class="badge badge-${tone}">${iconName ? icon(iconName, "icon icon-sm") : ""}<span>${escapeHtml(text)}</span></span>`;
}

function link(url: string | null | undefined, label: string, className = "", iconName?: string): string {
  if (!url) return "";
  const cls = className ? ` class="${className}"` : "";
  const iconHtml = iconName ? icon(iconName, "icon icon-sm") : "";
  return `<a${cls} href="${escapeHtml(safeUrl(url))}" target="_blank" rel="noopener noreferrer"><span>${escapeHtml(label)}</span>${iconHtml}</a>`;
}

function verdictTone(verdict: ReviewerVerdictKind): string {
  return verdict === "APPROVE" ? "ok" : verdict === "REJECT" ? "bad" : "neutral";
}

function verdictIcon(verdict: ReviewerVerdictKind): string {
  return verdict === "APPROVE" ? "i-check" : verdict === "REJECT" ? "i-x" : "i-alert";
}

function outcomeTone(outcome: string | undefined): string {
  if (outcome === "fixed") return "ok";
  if (outcome === "review-rejected" || outcome === "tirion-failed" || outcome === "gate-failed" || outcome === "tests-failed") return "bad";
  if (outcome === "uncharacterized" || outcome === "interrupted") return "warn";
  return "neutral";
}

function outcomeIcon(outcome: string | undefined): string {
  if (outcome === "fixed") return "i-check";
  if (outcome === "review-rejected" || outcome === "gate-failed" || outcome === "tests-failed" || outcome === "tirion-failed") return "i-x";
  if (outcome === "uncharacterized" || outcome === "interrupted") return "i-alert";
  return "i-dot";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatDateLabel(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return date;
  const month = MONTHS[Number(match[2]) - 1] ?? match[2];
  return `${Number(match[3])} ${month} ${match[1]}`;
}

function formatUtcStamp(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
  if (!match) return iso || "—";
  const month = MONTHS[Number(match[2]) - 1] ?? match[2];
  return `${Number(match[3])} ${month} ${match[1]}, ${match[4]}:${match[5]} UTC`;
}

function isPlugTest(night: NightModel): boolean {
  return night.resume.restarted.length > 0 || night.date === "2026-12-22";
}

function tabLabel(night: NightModel): string {
  if (isPlugTest(night)) return `${formatDateLabel(night.date)} · plug test`;
  return `${formatDateLabel(night.date)} · ${humanDuration(night.summary.durationMs)} shift`;
}

function headlineFor(night: NightModel): string {
  const s = night.summary;
  if (isPlugTest(night)) return `${s.ready} of ${s.attempted} fixes ready after the kill/restart.`;
  return `${s.ready} of ${s.attempted} fixes are ready for review.`;
}

function deckFor(night: NightModel): string {
  const s = night.summary;
  const label = isPlugTest(night) ? "Pull-the-plug test" : "Overnight shift";
  const parts = [
    `${label} · ${humanDuration(s.durationMs)} unattended · ${s.errors} error${s.errors === 1 ? "" : "s"}.`,
    `Scanned ${s.scanned} SonarQube issues, attempted ${s.attempted}, opened ${s.prsOpened} PR${s.prsOpened === 1 ? "" : "s"}, merged ${s.merged}.`
  ];
  if (s.needsAttention > 0) {
    parts.push(`${s.needsAttention} need${s.needsAttention === 1 ? "s" : ""} a human.`);
  }
  return parts.join(" ");
}

function renderLead(night: NightModel): string {
  const s = night.summary;
  const topReady = night.prCards.filter((card) => card.topReady);
  const quick =
    topReady.length > 0
      ? `<div class="quick-prs">
          <span class="quick-label">${icon("i-star", "icon icon-sm")}Review first</span>
          ${topReady
            .map((card) => link(card.prUrl, card.prNumber ? `PR #${card.prNumber}` : "PR", "quick-link", "i-external"))
            .join("")}
        </div>`
      : "";
  const facts: Array<[string, string]> = [
    ["Start", formatUtcStamp(s.startedAt)],
    ["End", formatUtcStamp(s.endedAt)],
    ["Base branch", night.baseBranch || "—"],
    ["Stop", `${s.stopReason} · ${s.errors} error${s.errors === 1 ? "" : "s"}`]
  ];
  return `<header class="lead">
    <div class="lead-main">
      <p class="kicker">Tirion fixes · Omega keeps going · SonarQube decides</p>
      <h1>${escapeHtml(headlineFor(night))}</h1>
      <p class="deck">${escapeHtml(deckFor(night))}</p>
      <div class="lead-actions">
        <a class="btn btn-primary" href="#ready-${escapeHtml(night.date)}"><span>Review ready PRs</span>${icon("i-arrow-down", "icon icon-sm")}</a>
        ${
          s.needsAttention > 0
            ? `<a class="btn btn-ghost" href="#needs-${escapeHtml(night.date)}"><span>Needs a human · ${s.needsAttention}</span>${icon("i-arrow-down", "icon icon-sm")}</a>`
            : `<span class="all-clear">${icon("i-check", "icon icon-sm")}Nothing needs a human</span>`
        }
      </div>
      ${quick}
    </div>
    <aside class="lead-side" aria-label="Shift facts">
      <div class="stamp" aria-label="${s.merged} merged. The crew never merges.">
        <span class="stamp-main">Never merges</span>
        <span class="stamp-sub">${s.merged} merged</span>
      </div>
      <dl class="lead-facts">
        ${facts.map(([key, value]) => `<div><dt>${escapeHtml(key)}</dt><dd>${escapeHtml(value)}</dd></div>`).join("")}
      </dl>
    </aside>
  </header>`;
}

function renderGlance(night: NightModel): string {
  const s = night.summary;
  const steps: Array<[string, number, string, boolean]> = [
    ["i-search", s.scanned, "scanned", false],
    ["i-list", s.planned, "picked", false],
    ["i-wrench", s.attempted, "attempted", false],
    ["i-pr", s.prsOpened, "PRs opened", false],
    ["i-check", s.ready, "ready", true]
  ];
  return `<section class="glance" aria-label="Night at a glance">
    <div class="panel flow-panel">
      <h2 class="panel-label">Night at a glance</h2>
      <div class="flow">
        ${steps
          .map(
            ([iconName, num, label, ready], index) =>
              `${index > 0 ? `<span class="flow-arrow" aria-hidden="true">${icon("i-chevron", "icon")}</span>` : ""}<div class="flow-step${ready ? " is-ready" : ""}">
                <span class="flow-icon">${icon(iconName, "icon")}</span>
                <span class="flow-num">${escapeHtml(String(num))}</span>
                <span class="flow-label">${escapeHtml(label)}</span>
              </div>`
          )
          .join("")}
      </div>
    </div>
    <div class="panel ledger-panel">
      <h2 class="panel-label">Shift ledger</h2>
      <dl class="ledger">
        <div><dt>Reviewer</dt><dd><strong>${s.reviewerApprove}</strong> approve · <strong>${s.reviewerReject}</strong> reject</dd></div>
        <div><dt>Merged</dt><dd><strong>${s.merged}</strong> — never merges</dd></div>
        <div><dt>Ticks</dt><dd><strong>${s.ticks}</strong> = ${s.ran} work + ${s.idle} idle</dd></div>
        <div><dt>Errors</dt><dd><strong>${s.errors}</strong></dd></div>
      </dl>
    </div>
  </section>`;
}

function renderTimeline(night: NightModel): string {
  const rows: string[] = [];
  for (const tick of night.timeline) {
    if (tick.kind === "idle") {
      rows.push(`<tr class="idle-row">
        <td colspan="7" class="idle-cell">${icon("i-clock", "icon icon-sm")}<span>${escapeHtml(
          `${tick.idleCount} idle heartbeats collapsed · first at ${shortTime(tick.at)}`
        )}</span></td>
      </tr>`);
      continue;
    }
    const resumeBits: string[] = [];
    if (tick.nightResume?.restarted) {
      resumeBits.push(
        badge(`CRASH RESUME · skipped ${tick.nightResume.skippedFinished} finished · ${tick.nightResume.pending} pending`, "warn", "i-refresh")
      );
    }
    if (tick.issueResume) {
      resumeBits.push(
        `<div class="resume-detail">${icon("i-refresh", "icon icon-sm")}<span><strong>RESUME ${escapeHtml(
          tick.issueResume.issueKey
        )}</strong> from superstep ${tick.issueResume.superstep} · completed: ${escapeHtml(
          tick.issueResume.completed.join(", ")
        )} · next: ${escapeHtml(tick.issueResume.next.join(", "))}</span></div>`
      );
    }
    const reviewer = tick.reviewerVerdict
      ? badge(tick.reviewerVerdict, verdictTone(tick.reviewerVerdict), verdictIcon(tick.reviewerVerdict))
      : tick.interrupted
        ? badge("No verdict", "warn", "i-alert")
        : `<span class="dash">—</span>`;
    const gate = tick.gateStatus
      ? `<strong class="gate-${tick.gateStatus === "OK" ? "ok" : "muted"}">${escapeHtml(tick.gateStatus)}</strong>${
          tick.sonarAfter && tick.sonarAfter !== "skipped" ? `<span class="sub">Rule ${escapeHtml(tick.sonarAfter)}</span>` : ""
        }`
      : `<span class="dash">—</span>`;
    const pr = tick.prUrl ? link(tick.prUrl, tick.prNumber ? `PR #${tick.prNumber}` : "PR", "inline-link", "i-external") : "";
    const outcome = tick.outcome
      ? badge(tick.outcomeLabel ?? tick.outcome, outcomeTone(tick.outcome), outcomeIcon(tick.outcome))
      : `<span class="dash">—</span>`;
    rows.push(`<tr class="${tick.interrupted ? "interrupted-row" : ""}">
      <td data-label="Time" class="time-cell">${escapeHtml(shortTime(tick.at))}</td>
      <td data-label="Issue">
        <div class="issue-cell">
          ${tick.planPosition ? `<span class="pick">Pick ${tick.planPosition}</span>` : ""}
          <code class="key">${escapeHtml(tick.issueKey ?? "—")}</code>
        </div>
      </td>
      <td data-label="Rule / file">
        <div class="rule-cell">
          <strong>${escapeHtml(tick.rule ? shortRule(tick.rule) : "—")}</strong>
          <span class="sub">${escapeHtml(tick.file ?? "")}</span>
        </div>
      </td>
      <td data-label="Tirion" class="num-cell">
        ${tick.tirionDurationMs !== undefined && tick.tirionDurationMs !== null ? escapeHtml(humanDuration(tick.tirionDurationMs)) : `<span class="dash">—</span>`}
        ${tick.characterizeDurationMs ? `<span class="sub">Char ${escapeHtml(humanDuration(tick.characterizeDurationMs))}</span>` : ""}
      </td>
      <td data-label="Reviewer">${reviewer}</td>
      <td data-label="Gate / PR"><div class="gate-cell">${gate}${pr}</div></td>
      <td data-label="Outcome"><div class="outcome-cell">${outcome}${resumeBits.length > 0 ? `<div class="resume-bits">${resumeBits.join("")}</div>` : ""}</div></td>
    </tr>`);
  }
  return `<section class="section" aria-labelledby="timeline-${escapeHtml(night.date)}">
    <div class="section-head">
      <h2 id="timeline-${escapeHtml(night.date)}">Timeline</h2>
      <span class="section-meta">${night.summary.ran} work ticks${night.summary.idle > 0 ? ` · ${night.summary.idle} idle heartbeats collapsed` : ""}</span>
    </div>
    <p class="section-sub">Every tick that touched an issue, in order. Idle heartbeats are folded into one row.</p>
    <div class="table-wrap">
      <table class="timeline">
        <thead><tr><th>Time (UTC)</th><th>Issue</th><th>Rule / file</th><th>Tirion</th><th>Reviewer</th><th>Gate / PR</th><th>Outcome</th></tr></thead>
        <tbody>${rows.join("")}</tbody>
      </table>
    </div>
  </section>`;
}

function renderPrCard(card: PrCard): string {
  const changed = card.changedFiles.map((file) => `<code>${escapeHtml(file)}</code>`).join("");
  const characterization =
    card.characterizationFiles.length > 0
      ? card.characterizationFiles.map((file) => `<code>${escapeHtml(file)}</code>`).join("")
      : card.characterizationNote
        ? escapeHtml(card.characterizationNote)
        : `<span class="dash">—</span>`;
  const reviewerText =
    card.reviewerVerdict === "APPROVE" ? "Approved" : card.reviewerReason || card.reviewerText || "No reason recorded";
  const reviewInput = card.reviewInputChars === null ? "No checkpoint" : `${card.reviewInputChars.toLocaleString("en-US")} chars`;
  return `<article class="pr-card ${card.ready ? "is-ready" : "is-draft"}">
    <header class="pr-head">
      <div class="pr-title">
        ${link(card.prUrl, card.prNumber ? `PR #${card.prNumber}` : "Pull request", "pr-link", "i-external")}
        <span class="pr-key"><code>${escapeHtml(card.issueKey)}</code> · ${escapeHtml(card.ruleShort)}</span>
      </div>
      <div class="badges">
        ${card.topReady ? badge("Review first", "accent", "i-star") : ""}
        ${card.ready ? badge("Ready for review", "ok", "i-check") : badge("Draft — not ready", "bad", "i-x")}
      </div>
    </header>
    <h3>${escapeHtml(card.message || card.rule)}</h3>
    <div class="facts">
      <div class="fact"><span class="k">File</span><span class="v"><code>${escapeHtml(card.file)}</code></span></div>
      <div class="fact"><span class="k">Gate</span> <strong>${escapeHtml(card.gateStatus)}</strong> <span class="v"><span class="sep">·</span> <span class="k-inline">Fixed rule</span> ${escapeHtml(card.sonarAfter ?? "not checked")}</span></div>
      <div class="fact"><span class="k">Reviewer</span><span class="v">${badge(card.reviewerVerdict, verdictTone(card.reviewerVerdict), verdictIcon(card.reviewerVerdict))} <span class="review-text">${escapeHtml(reviewerText)}</span></span></div>
      <div class="fact"><span class="k">Review input</span><span class="v">${escapeHtml(reviewInput)} ${card.reviewInputTruncated ? badge("truncated at 12k cap", "bad", "i-alert") : ""}</span></div>
    </div>
    ${card.honestCallout ? `<div class="callout">${icon("i-alert", "icon")}<span>${escapeHtml(card.honestCallout)}</span></div>` : ""}
    <details>
      <summary>${icon("i-chevron", "icon icon-sm")}Files, branch & run notes</summary>
      <div class="facts more-facts">
        <div class="fact"><span class="k">Branch</span><span class="v"><code>${escapeHtml(card.branch)}</code></span></div>
        <div class="fact"><span class="k">Changed files</span><span class="v">${card.changedFileCount}${changed ? `<span class="file-list">${changed}</span>` : ""}</span></div>
        <div class="fact"><span class="k">Characterization</span><span class="v">${characterization}</span></div>
        <div class="fact"><span class="k">Tirion</span><span class="v">${escapeHtml(humanDuration(card.tirionDurationMs))}${card.tirionSessionId ? ` · <code>${escapeHtml(card.tirionSessionId)}</code>` : ""}</span></div>
        <div class="fact"><span class="k">Run note</span><span class="v">${escapeHtml(card.note)}</span></div>
      </div>
      ${card.tirionSummary ? `<div class="detail-block"><h4>Tirion summary</h4><p>${escapeHtml(card.tirionSummary)}</p></div>` : ""}
      <div class="detail-block"><h4>Full Reviewer reply</h4><p>${escapeHtml(card.reviewerText || "(empty)")}</p></div>
    </details>
  </article>`;
}

function renderPrCards(night: NightModel): string {
  if (night.prCards.length === 0) {
    return `<section class="section" aria-labelledby="ready-${escapeHtml(night.date)}">
      <div class="section-head"><h2 id="ready-${escapeHtml(night.date)}">Pull requests</h2></div>
      <div class="empty-state">No pull requests were opened in this run.</div>
    </section>`;
  }
  const ordered = [...night.prCards].sort((a, b) => Number(b.ready) - Number(a.ready));
  return `<section class="section" aria-labelledby="ready-${escapeHtml(night.date)}">
    <div class="section-head">
      <h2 id="ready-${escapeHtml(night.date)}">Pull requests</h2>
      <span class="section-meta">${night.prCards.length} opened · ${night.summary.ready} ready · ${night.summary.draftRefused} rejected drafts</span>
    </div>
    <p class="section-sub">Top 3 ready PRs are marked Review first. Draft PRs stay open for a human and are never marked ready.</p>
    <div class="cards">${ordered.map(renderPrCard).join("")}</div>
  </section>`;
}

function renderNeedsHuman(night: NightModel): string {
  if (night.needsHuman.length === 0) {
    return `<section class="section" aria-labelledby="needs-${escapeHtml(night.date)}">
      <div class="section-head"><h2 id="needs-${escapeHtml(night.date)}">Needs a human</h2></div>
      <div class="empty-state">Nothing needs a human in this run.</div>
    </section>`;
  }
  return `<section class="section" aria-labelledby="needs-${escapeHtml(night.date)}">
    <div class="section-head">
      <h2 id="needs-${escapeHtml(night.date)}">Needs a human</h2>
      <span class="section-meta">${night.needsHuman.length} open outcome${night.needsHuman.length === 1 ? "" : "s"}</span>
    </div>
    <p class="section-sub">Non-fixed outcomes with the honest reason, the branch left behind, and the next step.</p>
    <div class="cards">
      ${night.needsHuman
        .map((item) => {
          const characterization =
            item.characterizationFiles.length > 0
              ? item.characterizationFiles.map((file) => `<code>${escapeHtml(file)}</code>`).join("")
              : item.characterizationNote
                ? escapeHtml(item.characterizationNote)
                : `<span class="dash">—</span>`;
          return `<article class="need-card tone-${outcomeTone(item.outcome)}">
            <header class="pr-head">
              <div class="pr-title">
                <span class="pr-key"><code>${escapeHtml(item.issueKey)}</code> · ${escapeHtml(item.ruleShort)}</span>
              </div>
              <div class="badges">
                ${badge(item.outcomeLabel, outcomeTone(item.outcome), outcomeIcon(item.outcome))}
                ${item.reviewerVerdict !== "UNKNOWN" ? badge(`Reviewer ${item.reviewerVerdict}`, verdictTone(item.reviewerVerdict), verdictIcon(item.reviewerVerdict)) : ""}
              </div>
            </header>
            <h3>${escapeHtml(item.message || item.rule)}</h3>
            <div class="facts">
              <div class="fact"><span class="k">File</span><span class="v"><code>${escapeHtml(item.file)}</code></span></div>
              <div class="fact"><span class="k">Why</span><span class="v">${escapeHtml(item.reason)}</span></div>
              <div class="fact"><span class="k">Tests / gate</span><span class="v">${escapeHtml(item.testsStatus)} · ${escapeHtml(item.gateStatus)}</span></div>
              ${
                item.draftPrUrl
                  ? `<div class="fact"><span class="k">Draft PR</span><span class="v">${link(
                      item.draftPrUrl,
                      item.draftPrUrl.replace(/^https?:\/\/github\.com\//, ""),
                      "inline-link",
                      "i-external"
                    )}</span></div>`
                  : ""
              }
            </div>
            <div class="next-step">
              <span class="next-label">What a person can do</span>
              <p>${escapeHtml(item.nextStep)}</p>
            </div>
            <details>
              <summary>${icon("i-chevron", "icon icon-sm")}Branch & characterization</summary>
              <div class="facts more-facts">
                <div class="fact"><span class="k">Branch</span><span class="v"><code>${escapeHtml(item.branch)}</code></span></div>
                <div class="fact"><span class="k">Characterization</span><span class="v">${characterization}</span></div>
              </div>
              <div class="detail-block"><h4>Full Reviewer reply</h4><p>${escapeHtml(item.reviewerText || "(empty)")}</p></div>
            </details>
          </article>`;
        })
        .join("")}
    </div>
  </section>`;
}

function renderResumeStrip(night: NightModel): string {
  const resume = night.resume;
  const cards: string[] = [];
  if (resume.cleanSpan) {
    const span = resume.cleanSpan;
    cards.push(`<div class="resume-card">
      <div class="resume-title">${icon("i-moon", "icon")}<span>Clean unattended shift · ${escapeHtml(night.date)} · ${escapeHtml(humanDuration(span.durationMs))}</span></div>
      <div class="resume-body">
        <div>${escapeHtml(formatUtcStamp(span.startedAt))} → ${escapeHtml(formatUtcStamp(span.endedAt))} · exited on its own (<code>${escapeHtml(span.reason)}</code>) · ${span.errors} errors.</div>
        <div>${span.ticks} ticks = ${span.ran} work ticks + ${span.idle} idle heartbeats. ${resume.withinShiftSkips} within-shift ticks skipped finished issues — not crash resumes.</div>
        <div class="muted">Finished steps do not repeat.</div>
      </div>
    </div>`);
  }
  for (const restarted of resume.restarted) {
    const issueLines = restarted.issueResumes
      .map(
        (issue) =>
          `<li><code>${escapeHtml(issue.issueKey)}</code> resumed at superstep ${issue.superstep} · completed: ${escapeHtml(
            issue.completed.join(", ")
          )} · next: ${escapeHtml(issue.next.join(", "))}</li>`
      )
      .join("");
    const repeated =
      resume.repeatedInFlight.length > 0
        ? `<div>Repeated in-flight <code>tirion.fix.start</code>: ${resume.repeatedInFlight
            .map((item) => `<code>${escapeHtml(item.issueKey)}</code> × ${item.fixStarts}`)
            .join(", ")} — reruns from its checkpoint and is idempotent.</div>`
        : "";
    cards.push(`<div class="resume-card is-crash">
      <div class="resume-title">${icon("i-zap", "icon")}<span>Pull-the-plug test · logical night ${escapeHtml(night.date)}</span></div>
      <div class="resume-body">
        <div>${badge(`CRASH RESUME · skipped ${restarted.skippedFinished} finished · ${restarted.pending} pending`, "warn", "i-refresh")}</div>
        <div><strong>RESUME</strong> at ${escapeHtml(formatUtcStamp(restarted.at))} · <code>night.resume</code> skipped ${restarted.skippedFinished} finished issue(s), ${restarted.pending} pending.</div>
        ${issueLines ? `<ul>${issueLines}</ul>` : ""}
        ${repeated}
        <div class="muted">Finished steps do not repeat; the in-flight step reruns from its last checkpoint. One result per issue, no duplicate branch or PR.</div>
      </div>
    </div>`);
  }
  if (cards.length === 0) return "";
  return `<section class="section" aria-labelledby="resume-${escapeHtml(night.date)}">
    <div class="section-head">
      <h2 id="resume-${escapeHtml(night.date)}">Resume evidence</h2>
      <span class="section-meta">${resume.restarted.length > 0 ? "Pull-the-plug test" : "Clean shift"}</span>
    </div>
    <div class="resume-grid">${cards.join("")}</div>
  </section>`;
}

function renderCostAndEvidence(night: NightModel): string {
  const links = [
    link(night.evidence.rawLog, "Raw JSONL log", "evidence-link", "i-file"),
    link(night.evidence.plan, "plan.json", "evidence-link", "i-file"),
    link(night.evidence.results, "results/", "evidence-link", "i-file"),
    link(night.evidence.checkpoints, "checkpoints/", "evidence-link", "i-file"),
    night.evidence.morningReport ? link(night.evidence.morningReport, "MORNING_REPORT.md", "evidence-link", "i-file") : "",
    night.evidence.readme ? link(night.evidence.readme, "Run README", "evidence-link", "i-file") : "",
    night.evidence.overnightRun ? link(night.evidence.overnightRun, "Overnight run notes", "evidence-link", "i-file") : "",
    link(night.evidence.plugTest, "Plug-test docs", "evidence-link", "i-file")
  ].filter(Boolean);
  const perReady =
    night.externalSpend && night.summary.ready > 0
      ? `≈ $${(night.externalSpend.amountUsd / night.summary.ready).toFixed(3)} per ready PR.`
      : "";
  return `<section class="section" aria-labelledby="cost-${escapeHtml(night.date)}">
    <div class="section-head">
      <h2 id="cost-${escapeHtml(night.date)}">Cost & evidence</h2>
    </div>
    <div class="cost-grid">
      <div class="cost-box">
        <div class="cost-label">Reviewer cost (exact)</div>
        <div class="cost-value">${escapeHtml(usd(night.reviewerCostUsd))}</div>
        <div class="cost-note">Sum of <code>reviewer.call.usage.providerReportedCost</code> across ${night.reviewerCalls} call(s).</div>
      </div>
      ${
        night.externalSpend
          ? `<div class="cost-box">
        <div class="cost-label">External spend (measured outside the log)</div>
        <div class="cost-value">~$${escapeHtml(night.externalSpend.amountUsd.toFixed(3))}</div>
        <div class="cost-note">${escapeHtml(night.externalSpend.label)} Source: ${link(
          night.externalSpend.sourceUrl,
          night.externalSpend.source,
          "inline-link",
          "i-external"
        )}${perReady ? ` ${escapeHtml(perReady)}` : ""}</div>
      </div>`
          : ""
      }
    </div>
    <div class="evidence-links">${links.join("")}</div>
  </section>`;
}

function renderNightPanel(night: NightModel, active: boolean): string {
  return `<section class="night-panel" id="panel-${escapeHtml(night.date)}" role="tabpanel" aria-labelledby="tab-${escapeHtml(
    night.date
  )}" data-night-panel="${escapeHtml(night.date)}"${active ? "" : " hidden"}>
    ${renderLead(night)}
    ${renderGlance(night)}
    ${renderPrCards(night)}
    ${renderNeedsHuman(night)}
    ${renderTimeline(night)}
    ${renderResumeStrip(night)}
    ${renderCostAndEvidence(night)}
  </section>`;
}

const SVG_SPRITE = `<svg class="svg-sprite" aria-hidden="true" focusable="false">
  <symbol id="i-moon" viewBox="0 0 24 24"><path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8Z"/></symbol>
  <symbol id="i-zap" viewBox="0 0 24 24"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z"/></symbol>
  <symbol id="i-check" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m8.5 12.5 2.5 2.5 4.5-5"/></symbol>
  <symbol id="i-x" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/></symbol>
  <symbol id="i-alert" viewBox="0 0 24 24"><path d="M10.3 3.8 2.4 17.4A2 2 0 0 0 4.1 20h15.8a2 2 0 0 0 1.7-2.6L13.7 3.8a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></symbol>
  <symbol id="i-clock" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></symbol>
  <symbol id="i-refresh" viewBox="0 0 24 24"><path d="M20 11a8 8 0 0 0-14.6-4L4 9"/><path d="M4 4v5h5"/><path d="M4 13a8 8 0 0 0 14.6 4L20 15"/><path d="M20 20v-5h-5"/></symbol>
  <symbol id="i-external" viewBox="0 0 24 24"><path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/></symbol>
  <symbol id="i-file" viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z"/><path d="M14 3v5h5"/></symbol>
  <symbol id="i-star" viewBox="0 0 24 24"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9L12 3Z"/></symbol>
  <symbol id="i-dot" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/></symbol>
  <symbol id="i-arrow-down" viewBox="0 0 24 24"><path d="M12 5v14"/><path d="m6 13 6 6 6-6"/></symbol>
  <symbol id="i-chevron" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></symbol>
  <symbol id="i-search" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></symbol>
  <symbol id="i-list" viewBox="0 0 24 24"><path d="M8 6h12"/><path d="M8 12h12"/><path d="M8 18h12"/><path d="M4 6h.01"/><path d="M4 12h.01"/><path d="M4 18h.01"/></symbol>
  <symbol id="i-wrench" viewBox="0 0 24 24"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.8 2.8-2.2-2.2 2.8-2.8Z"/></symbol>
  <symbol id="i-pr" viewBox="0 0 24 24"><circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7"/><path d="M18 10.5c0 4-4 4.5-7.5 5"/><path d="m14.5 5.5 2 2.5-2 2.5"/></symbol>
  <symbol id="i-shield" viewBox="0 0 24 24"><path d="M12 3 5 6v5c0 4.4 3 8.2 7 10 4-1.8 7-5.6 7-10V6l-7-3Z"/><path d="m9 12 2 2 4-4"/></symbol>
</svg>`;

const DASHBOARD_CSS = `
:root {
  color-scheme: light;
  --paper: #f4f0e8;
  --surface: #fffdf9;
  --surface-2: #f8f4ec;
  --ink: #1c1917;
  --ink-2: #3f3a34;
  --muted: #6a6258;
  --faint: #978e81;
  --line: #e2dccf;
  --line-strong: #cbc3b3;
  --accent: #1d4ed8;
  --accent-ink: #1e3a8a;
  --accent-soft: #e9eefb;
  --accent-line: #c7d5f7;
  --ok: #166534;
  --ok-bg: #e8f3ea;
  --ok-line: #c2dfc9;
  --bad: #b42318;
  --bad-bg: #fbeceb;
  --bad-line: #f0c6c1;
  --warn: #92400e;
  --warn-bg: #fbf1d9;
  --warn-line: #ead29a;
  --neutral-bg: #eee9df;
  --neutral-ink: #44403c;
  --shadow: 0 1px 2px rgba(28, 25, 23, 0.04), 0 10px 28px rgba(28, 25, 23, 0.05);
  --radius: 12px;
  --radius-sm: 8px;
  --font-display: ui-serif, "New York", "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif;
  --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  --font-mono: ui-monospace, "SF Mono", "Cascadia Code", Menlo, Consolas, monospace;
}
* { box-sizing: border-box; }
html { background: var(--paper); scroll-behavior: smooth; }
body { margin: 0; background: var(--paper); color: var(--ink); font-family: var(--font-sans); font-size: 16px; line-height: 1.5; -webkit-font-smoothing: antialiased; }
a { color: var(--accent-ink); text-decoration: none; }
a:hover { text-decoration: underline; text-underline-offset: 2px; }
button { font: inherit; }
code { font-family: var(--font-mono); font-size: 14px; background: var(--surface-2); border: 1px solid var(--line); border-radius: 5px; padding: 1px 5px; overflow-wrap: anywhere; }
strong { font-weight: 700; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.svg-sprite { position: absolute; width: 0; height: 0; overflow: hidden; }
.icon { width: 18px; height: 18px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.icon-sm { width: 15px; height: 15px; }
.skip-link { position: absolute; left: -9999px; top: 8px; z-index: 20; background: var(--ink); color: var(--surface); padding: 10px 14px; border-radius: 8px; font-size: 15px; font-weight: 600; }
.skip-link:focus { left: 16px; }
.page { max-width: 1200px; margin: 0 auto; padding: 24px 28px 40px; }
.masthead { border-bottom: 2px solid var(--ink); padding-bottom: 16px; }
.masthead-bar { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.brand { display: flex; align-items: center; gap: 12px; min-width: 0; }
.brand-mark { width: 42px; height: 42px; border-radius: 11px; background: var(--ink); color: #fffdf9; display: grid; place-items: center; flex: none; }
.brand-mark .icon { width: 22px; height: 22px; }
.brand-text { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.brand-name { font-family: var(--font-display); font-size: 24px; font-weight: 700; line-height: 1.05; letter-spacing: -0.01em; }
.brand-sub { font-size: 14px; font-weight: 650; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted); }
.top-links { display: flex; align-items: center; gap: 20px; flex-wrap: wrap; }
.top-link { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; color: var(--ink-2); font-size: 15px; font-weight: 600; border-bottom: 1px solid transparent; }
.top-link:hover { color: var(--ink); border-bottom-color: var(--ink); text-decoration: none; }
.top-link .icon { color: var(--muted); }
.tabs-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-top: 20px; }
.night-switcher { display: inline-flex; gap: 4px; padding: 4px; background: var(--surface-2); border: 1px solid var(--line); border-radius: 11px; }
.night-tab { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 42px; padding: 0 15px; border: 1px solid transparent; border-radius: 8px; background: transparent; color: var(--muted); font-size: 15px; font-weight: 600; cursor: pointer; white-space: nowrap; }
.night-tab:hover { color: var(--ink); }
.night-tab[aria-selected="true"] { background: var(--surface); color: var(--ink); border-color: var(--line-strong); box-shadow: 0 1px 2px rgba(28, 25, 23, 0.06); }
.tabs-meta { display: inline-flex; align-items: center; gap: 7px; color: var(--muted); font-size: 14px; }
.tabs-meta code { font-size: 14px; }
.night-panel { padding-top: 28px; }
.lead { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 40px; align-items: start; padding-bottom: 28px; border-bottom: 1px solid var(--line); }
.kicker { margin: 0 0 12px; color: var(--muted); font-size: 14px; font-weight: 700; letter-spacing: 0.09em; text-transform: uppercase; }
.lead h1 { margin: 0; max-width: 17ch; font-family: var(--font-display); font-size: clamp(38px, 5.2vw, 60px); line-height: 1.03; font-weight: 700; letter-spacing: -0.025em; }
.deck { margin: 18px 0 0; max-width: 64ch; font-size: 18px; line-height: 1.55; color: var(--ink-2); }
.lead-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 22px; }
.btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 44px; padding: 0 16px; border: 1px solid transparent; border-radius: 9px; font-size: 15px; font-weight: 650; }
.btn:hover { text-decoration: none; }
.btn-primary { background: var(--ink); color: #fffdf9; }
.btn-primary:hover { background: #000; }
.btn-ghost { background: var(--surface); color: var(--ink); border-color: var(--line-strong); }
.btn-ghost:hover { border-color: var(--ink); }
.all-clear { display: inline-flex; align-items: center; gap: 7px; color: var(--ok); font-size: 15px; font-weight: 600; }
.quick-prs { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 16px; }
.quick-label { display: inline-flex; align-items: center; gap: 5px; color: var(--muted); font-size: 14px; font-weight: 600; margin-right: 2px; }
.quick-label .icon { color: #b45309; }
.quick-link { display: inline-flex; align-items: center; gap: 5px; min-height: 32px; padding: 0 10px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--surface); color: var(--ink); font-size: 14px; font-weight: 650; }
.quick-link:hover { border-color: var(--ink); text-decoration: none; }
.quick-link .icon { color: var(--muted); }
.lead-side { display: flex; flex-direction: column; align-items: flex-start; gap: 20px; }
.stamp { display: inline-flex; flex-direction: column; align-items: center; gap: 2px; padding: 10px 16px 9px; border: 2px solid var(--bad); border-radius: 8px; color: var(--bad); transform: rotate(-2deg); background: var(--surface); }
.stamp-main { font-family: var(--font-display); font-size: 20px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; line-height: 1.1; }
.stamp-sub { font-size: 14px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; }
.lead-facts { margin: 0; display: flex; flex-direction: column; gap: 12px; width: 100%; }
.lead-facts div { display: flex; flex-direction: column; gap: 2px; padding-bottom: 10px; border-bottom: 1px solid var(--line); }
.lead-facts div:last-child { border-bottom: 0; padding-bottom: 0; }
.lead-facts dt { color: var(--muted); font-size: 14px; font-weight: 600; }
.lead-facts dd { margin: 0; font-size: 15px; font-weight: 550; color: var(--ink); overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.glance { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(280px, 1fr); gap: 18px; margin-top: 28px; }
.panel { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 20px 22px; box-shadow: var(--shadow); min-width: 0; }
.panel-label { margin: 0 0 16px; color: var(--muted); font-family: var(--font-sans); font-size: 14px; font-weight: 700; letter-spacing: 0.09em; text-transform: uppercase; }
.flow { display: flex; align-items: center; gap: 6px; }
.flow-step { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; flex: 1 1 0; min-width: 0; }
.flow-icon { color: var(--muted); display: grid; place-items: center; margin-bottom: 4px; }
.flow-num { font-family: var(--font-display); font-size: 36px; line-height: 1; font-weight: 700; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.flow-label { font-size: 15px; color: var(--muted); font-weight: 550; }
.flow-step.is-ready .flow-num, .flow-step.is-ready .flow-icon { color: var(--ok); }
.flow-arrow { color: var(--line-strong); flex: none; margin-top: 10px; }
.flow-arrow .icon { width: 20px; height: 20px; }
.ledger { margin: 0; display: flex; flex-direction: column; gap: 10px; }
.ledger div { display: flex; align-items: baseline; justify-content: space-between; gap: 14px; padding-bottom: 10px; border-bottom: 1px solid var(--line); }
.ledger div:last-child { border-bottom: 0; padding-bottom: 0; }
.ledger dt { color: var(--muted); font-size: 14px; font-weight: 600; }
.ledger dd { margin: 0; font-size: 15px; color: var(--ink-2); text-align: right; font-variant-numeric: tabular-nums; }
.ledger strong { color: var(--ink); }
.section { margin-top: 44px; }
.section-head { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 6px; }
.section-head h2 { margin: 0; font-family: var(--font-display); font-size: 30px; line-height: 1.15; font-weight: 700; letter-spacing: -0.015em; }
.section-meta { color: var(--muted); font-size: 15px; font-variant-numeric: tabular-nums; }
.section-sub { margin: 0 0 18px; color: var(--muted); font-size: 15px; line-height: 1.5; max-width: 82ch; }
.cards { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; align-items: start; }
.pr-card, .need-card { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 20px; box-shadow: var(--shadow); min-width: 0; }
.pr-card.is-ready { border-top: 4px solid var(--ok); }
.pr-card.is-draft { border-top: 4px solid var(--bad); }
.need-card.tone-bad { border-top: 4px solid var(--bad); }
.need-card.tone-warn { border-top: 4px solid #c47a12; }
.need-card.tone-neutral { border-top: 4px solid var(--line-strong); }
.pr-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.pr-title { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; min-width: 0; }
.pr-link { display: inline-flex; align-items: center; gap: 6px; font-size: 20px; line-height: 1.2; font-weight: 750; letter-spacing: -0.01em; color: var(--accent-ink); }
.pr-link:hover { color: var(--accent); }
.pr-key { color: var(--muted); font-size: 14px; overflow-wrap: anywhere; }
.pr-key code { font-size: 14px; }
.badges { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; max-width: 100%; }
.pr-card h3, .need-card h3 { margin: 14px 0; font-size: 17px; line-height: 1.45; font-weight: 650; letter-spacing: -0.005em; }
.badge { display: inline-flex; align-items: center; gap: 6px; min-height: 28px; max-width: 100%; padding: 3px 10px; border: 1px solid transparent; border-radius: 999px; font-size: 14px; line-height: 1.25; font-weight: 650; white-space: normal; text-align: left; }
.badge > span { min-width: 0; }
.badge .icon { width: 15px; height: 15px; }
.badge-ok { background: var(--ok-bg); color: var(--ok); border-color: var(--ok-line); }
.badge-bad { background: var(--bad-bg); color: var(--bad); border-color: var(--bad-line); }
.badge-warn { background: var(--warn-bg); color: var(--warn); border-color: var(--warn-line); }
.badge-neutral { background: var(--neutral-bg); color: var(--neutral-ink); border-color: var(--line); }
.badge-accent { background: var(--accent-soft); color: var(--accent-ink); border-color: var(--accent-line); }
.facts { display: flex; flex-direction: column; gap: 9px; }
.fact { display: flex; align-items: flex-start; gap: 12px; font-size: 15px; line-height: 1.5; }
.fact > .k:first-child { flex: 0 0 118px; color: var(--muted); }
.fact .k, .k-inline { color: var(--muted); }
.fact > .v { flex: 1 1 0; min-width: 0; overflow-wrap: anywhere; }
.fact .sep { color: var(--faint); }
.fact code { font-size: 14px; }
.review-text { color: var(--ink-2); }
.file-list { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.more-facts { margin-top: 12px; }
.callout { display: flex; align-items: flex-start; gap: 10px; margin-top: 16px; padding: 12px 14px; border: 1px solid var(--warn-line); border-radius: var(--radius-sm); background: var(--warn-bg); color: var(--warn); font-size: 15px; line-height: 1.5; font-weight: 500; }
.callout .icon { margin-top: 2px; }
.next-step { margin-top: 16px; padding: 12px 14px; border-radius: var(--radius-sm); background: var(--surface-2); border: 1px solid var(--line); }
.next-label { display: block; color: var(--muted); font-size: 14px; font-weight: 650; margin-bottom: 3px; }
.next-step p { margin: 0; font-size: 15px; line-height: 1.5; color: var(--ink-2); }
details { margin-top: 16px; padding-top: 12px; border-top: 1px solid var(--line); font-size: 15px; }
summary { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; color: var(--ink-2); font-weight: 600; list-style: none; }
summary::-webkit-details-marker { display: none; }
summary:hover { color: var(--accent-ink); }
details[open] summary .icon { transform: rotate(90deg); }
summary .icon { transition: transform 120ms ease; }
.detail-block { margin-top: 14px; }
.detail-block h4 { margin: 0 0 4px; font-size: 14px; font-weight: 650; color: var(--muted); }
.detail-block p { margin: 0; font-size: 15px; line-height: 1.55; color: var(--ink-2); white-space: pre-wrap; overflow-wrap: anywhere; }
.empty-state { border: 1px dashed var(--line-strong); border-radius: var(--radius); padding: 20px; color: var(--muted); font-size: 15px; background: var(--surface); }
.table-wrap { overflow-x: auto; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow); }
table.timeline { width: 100%; border-collapse: collapse; font-size: 15px; }
.timeline th { text-align: left; padding: 12px; background: var(--surface-2); color: var(--muted); font-size: 14px; font-weight: 650; white-space: nowrap; border-bottom: 1px solid var(--line); }
.timeline td { padding: 14px 12px; border-bottom: 1px solid var(--line); vertical-align: top; }
.timeline tr:last-child td { border-bottom: 0; }
.timeline .time-cell { white-space: nowrap; color: var(--muted); font-size: 14px; font-variant-numeric: tabular-nums; }
.timeline .num-cell { white-space: nowrap; font-variant-numeric: tabular-nums; }
.idle-row td { background: var(--surface-2); color: var(--muted); }
.idle-cell { font-size: 15px; }
.idle-cell .icon { vertical-align: -3px; margin-right: 8px; }
.interrupted-row td { background: #fffaf0; }
.issue-cell, .rule-cell, .gate-cell, .outcome-cell { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; min-width: 0; }
.pick { color: var(--muted); font-size: 14px; font-weight: 600; }
.key { color: var(--ink); font-size: 14px; background: transparent; border: 0; padding: 0; white-space: nowrap; }
.rule-cell strong { font-weight: 650; }
.sub { color: var(--muted); font-size: 14px; line-height: 1.4; overflow-wrap: anywhere; }
.gate-ok { color: var(--ok); }
.gate-muted { color: var(--muted); }
.dash { color: var(--faint); }
.muted { color: var(--muted); }
.inline-link { display: inline-flex; align-items: center; gap: 4px; font-weight: 600; font-size: 14px; }
.resume-bits { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; margin-top: 2px; }
.resume-detail { display: flex; align-items: flex-start; gap: 6px; color: var(--warn); font-size: 14px; line-height: 1.45; }
.resume-detail .icon { margin-top: 2px; }
.resume-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 18px; align-items: start; }
.resume-card { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 20px; box-shadow: var(--shadow); min-width: 0; }
.resume-card.is-crash { border-left: 4px solid var(--warn); }
.resume-title { display: flex; align-items: center; gap: 9px; margin-bottom: 12px; font-size: 17px; line-height: 1.35; font-weight: 700; }
.resume-title .icon { color: var(--muted); }
.resume-body { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; color: var(--ink-2); font-size: 15px; line-height: 1.55; overflow-wrap: anywhere; }
.resume-body ul { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 5px; }
.cost-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; margin-bottom: 18px; }
.cost-box { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 20px; box-shadow: var(--shadow); min-width: 0; }
.cost-label { color: var(--muted); font-size: 14px; font-weight: 650; }
.cost-value { margin: 6px 0; font-family: var(--font-display); font-size: 38px; line-height: 1.05; font-weight: 700; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.cost-note { color: var(--muted); font-size: 15px; line-height: 1.5; }
.cost-note code { font-size: 14px; }
.evidence-links { display: flex; flex-wrap: wrap; gap: 10px; }
.evidence-link { display: inline-flex; align-items: center; gap: 8px; min-height: 42px; padding: 0 14px; border: 1px solid var(--line-strong); border-radius: 9px; background: var(--surface); color: var(--ink-2); font-size: 15px; font-weight: 600; }
.evidence-link:hover { border-color: var(--ink); color: var(--ink); text-decoration: none; }
.evidence-link .icon { color: var(--muted); }
.footer { margin-top: 48px; padding-top: 18px; border-top: 1px solid var(--line-strong); display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; color: var(--muted); font-size: 14px; }
.footer code { font-size: 14px; }
[hidden] { display: none !important; }
@media (max-width: 960px) {
  .lead { grid-template-columns: minmax(0, 1fr); gap: 24px; }
  .lead-side { flex-direction: row; align-items: center; flex-wrap: wrap; gap: 20px; }
  .lead-facts { flex: 1 1 320px; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 20px; width: auto; }
  .lead-facts div { padding-bottom: 0; border-bottom: 0; }
  .glance { grid-template-columns: minmax(0, 1fr); }
  .cards, .resume-grid, .cost-grid { grid-template-columns: minmax(0, 1fr); }
  .table-wrap { border: 0; border-radius: 0; background: transparent; box-shadow: none; overflow: visible; }
  table.timeline, .timeline tbody, .timeline tr, .timeline td { display: block; width: 100%; }
  .timeline thead { display: none; }
  .timeline tr { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 12px 14px; margin-bottom: 10px; box-shadow: var(--shadow); }
  .timeline tr:last-child { margin-bottom: 0; }
  .timeline td { border: 0; padding: 4px 0; display: grid; grid-template-columns: 112px minmax(0, 1fr); gap: 10px; align-items: start; }
  .timeline td::before { content: attr(data-label); color: var(--muted); font-size: 14px; font-weight: 600; }
  .timeline td[colspan] { display: flex; align-items: center; gap: 8px; }
  .timeline td[colspan] .icon { vertical-align: 0; margin-right: 0; }
  .timeline td[colspan]::before { display: none; }
  .timeline tr.idle-row { background: var(--surface-2); box-shadow: none; }
  .interrupted-row td { background: transparent; }
}
@media (max-width: 760px) {
  .page { padding: 18px 16px 32px; }
  .brand-name { font-size: 21px; }
  .top-links { gap: 16px; }
  .tabs-row { align-items: stretch; }
  .night-switcher { display: grid; grid-template-columns: 1fr 1fr; width: 100%; }
  .night-tab { white-space: normal; padding: 6px 10px; }
  .tabs-meta { display: none; }
  .night-panel { padding-top: 22px; }
  .lead { padding-bottom: 22px; }
  .lead h1 { font-size: clamp(32px, 10vw, 42px); max-width: none; }
  .deck { font-size: 17px; }
  .lead-side { align-items: flex-start; }
  .stamp { transform: none; }
  .lead-facts { grid-template-columns: minmax(0, 1fr); }
  .panel { padding: 16px; }
  .flow { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
  .flow-step { flex: none; }
  .flow-step.is-ready { grid-column: 1 / -1; }
  .flow-arrow { display: none; }
  .section { margin-top: 36px; }
  .section-head h2 { font-size: 26px; }
  .pr-card, .need-card, .resume-card, .cost-box { padding: 16px; }
  .fact > .k:first-child { flex-basis: 104px; }
}
@media (max-width: 460px) {
  .masthead-bar { align-items: flex-start; }
  .lead-actions { align-items: stretch; flex-direction: column; }
  .btn { width: 100%; }
  .lead-facts { grid-template-columns: minmax(0, 1fr); }
  .flow-num { font-size: 32px; }
  .fact > .k:first-child { flex-basis: 92px; }
  .fact { gap: 10px; }
  .timeline td { grid-template-columns: 96px minmax(0, 1fr); }
  .footer { flex-direction: column; align-items: flex-start; }
}
@media print {
  :root { --paper: #fff; --surface: #fff; --surface-2: #f7f7f7; --shadow: none; }
  body { background: #fff; }
  .skip-link, .tabs-row, .lead-actions, .quick-prs, .top-links { display: none !important; }
  .night-panel[hidden] { display: none !important; }
  .pr-card, .need-card, .resume-card, .cost-box, .panel { box-shadow: none; break-inside: avoid; }
  details { display: block; }
}
@media (prefers-reduced-motion: reduce) {
  html { scroll-behavior: auto; }
  summary .icon { transition: none; }
}
`;

export function renderDashboardHtml(model: DashboardModel): string {
  const tabs =
    model.nights.length > 1
      ? `<nav class="night-switcher" role="tablist" aria-label="Night switcher">${model.nights
          .map((night) => {
            const active = night.date === model.defaultDate;
            return `<button type="button" role="tab" id="tab-${escapeHtml(night.date)}" class="night-tab${
              active ? " active" : ""
            }" data-night-tab="${escapeHtml(night.date)}" aria-controls="panel-${escapeHtml(night.date)}" aria-selected="${
              active ? "true" : "false"
            }" tabindex="${active ? "0" : "-1"}">${icon(isPlugTest(night) ? "i-zap" : "i-moon", "icon icon-sm")}<span>${escapeHtml(
              tabLabel(night)
            )}</span></button>`;
          })
          .join("")}</nav>`
      : "";
  const panels = model.nights.map((night) => renderNightPanel(night, night.date === model.defaultDate)).join("");
  const switcherScript =
    model.nights.length > 1
      ? `<script>
(function () {
  var tabs = Array.prototype.slice.call(document.querySelectorAll("[data-night-tab]"));
  var panels = Array.prototype.slice.call(document.querySelectorAll("[data-night-panel]"));
  if (!tabs.length) return;
  function activate(date, focus) {
    for (var t = 0; t < tabs.length; t += 1) {
      var isActive = tabs[t].getAttribute("data-night-tab") === date;
      tabs[t].classList.toggle("active", isActive);
      tabs[t].setAttribute("aria-selected", isActive ? "true" : "false");
      tabs[t].setAttribute("tabindex", isActive ? "0" : "-1");
      if (isActive && focus) tabs[t].focus();
    }
    for (var p = 0; p < panels.length; p += 1) {
      panels[p].hidden = panels[p].getAttribute("data-night-panel") !== date;
    }
  }
  function select(date, focus) {
    activate(date, focus);
    if (window.history && history.replaceState) history.replaceState(null, "", "#" + date);
  }
  for (var i = 0; i < tabs.length; i += 1) {
    tabs[i].addEventListener("click", function (event) {
      select(event.currentTarget.getAttribute("data-night-tab"), false);
    });
    tabs[i].addEventListener("keydown", function (event) {
      var key = event.key;
      if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return;
      event.preventDefault();
      var current = tabs.indexOf(event.currentTarget);
      var next = key === "Home" ? 0 : key === "End" ? tabs.length - 1 : key === "ArrowRight" ? (current + 1) % tabs.length : (current - 1 + tabs.length) % tabs.length;
      select(tabs[next].getAttribute("data-night-tab"), true);
    });
  }
  var hash = (window.location.hash || "").replace(/^#/, "");
  var initial = tabs.filter(function (tab) { return tab.getAttribute("data-night-tab") === hash; })[0];
  if (initial) activate(initial.getAttribute("data-night-tab"), false);
  window.addEventListener("hashchange", function () {
    var nextHash = (window.location.hash || "").replace(/^#/, "");
    var target = tabs.filter(function (tab) { return tab.getAttribute("data-night-tab") === nextHash; })[0];
    if (target) activate(target.getAttribute("data-night-tab"), false);
  });
})();
</script>`
      : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="Night Shift Crew morning dashboard: overnight SonarQube fixes, PRs, Reviewer verdicts, quality gates, resume evidence and cost.">
<title>Night Shift Crew — Morning Dashboard</title>
<style>${DASHBOARD_CSS}</style>
</head>
<body>
<a class="skip-link" href="#main">Skip to report</a>
${SVG_SPRITE}
<div class="page">
  <header class="masthead">
    <div class="masthead-bar">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">${icon("i-moon")}</span>
        <div class="brand-text">
          <span class="brand-name">Night Shift Crew</span>
          <span class="brand-sub">Morning report</span>
        </div>
      </div>
      <nav class="top-links" aria-label="Links">
        ${link(model.repoUrl, "Repository", "top-link", "i-external")}
        ${link(DEFAULT_SONAR_URL, "SonarQube", "top-link", "i-external")}
        ${link(`${model.repoUrl}/blob/main/runs/README.md`, "Evidence", "top-link", "i-file")}
      </nav>
    </div>
  </header>
  <div class="tabs-row">
    ${tabs}
    <span class="tabs-meta">${icon("i-shield", "icon icon-sm")}Read-only · generated from <code>runs/</code></span>
  </div>
  <main id="main">
    ${panels}
  </main>
  <footer class="footer">
    <span>Deterministic static HTML generated from <code>runs/</code> · offline · no secrets or private paths</span>
    <span>The crew never merges.</span>
  </footer>
</div>
${switcherScript}
</body>
</html>
`;
}

export interface WriteDashboardResult {
  model: DashboardModel;
  html: string;
}

export function writeDashboard(
  runsDir: string,
  outPath: string,
  options: DashboardOptions & { dates?: string[] } = {}
): WriteDashboardResult {
  const data = loadDashboardData(runsDir, options.dates);
  const model = buildDashboardModel(data, options);
  const html = renderDashboardHtml(model);
  assertSafeDashboardHtml(html);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, html);
  return { model, html };
}
