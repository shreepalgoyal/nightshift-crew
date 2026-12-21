import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { IssueResult, NightPlan } from "./state.js";

export const DEFAULT_REPO_URL = "https://github.com/shreepalgoyal/nightshift-crew";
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

function pill(text: string, tone = "neutral"): string {
  return `<span class="pill pill-${tone}">${escapeHtml(text)}</span>`;
}

function link(url: string | null | undefined, label: string, className = ""): string {
  if (!url) return "";
  const cls = className ? ` class="${className}"` : "";
  return `<a${cls} href="${escapeHtml(safeUrl(url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
}

function verdictTone(verdict: ReviewerVerdictKind): string {
  return verdict === "APPROVE" ? "ok" : verdict === "REJECT" ? "bad" : "muted";
}

function outcomeTone(outcome: string | undefined): string {
  if (outcome === "fixed") return "ok";
  if (outcome === "review-rejected" || outcome === "tirion-failed" || outcome === "gate-failed" || outcome === "tests-failed") return "bad";
  if (outcome === "uncharacterized" || outcome === "interrupted") return "warn";
  return "muted";
}

function renderSummary(night: NightModel): string {
  const s = night.summary;
  const metrics: Array<[string, string, string]> = [
    ["Issues attempted", String(s.attempted), `${s.planned} picked of ${s.scanned} scanned`],
    ["PRs opened", String(s.prsOpened), `${s.ready} ready · ${s.draftRefused} drafts refused`],
    ["Ready for review", String(s.ready), "Reviewer approved + tests + coverage + gate OK + rule gone"],
    ["Needs a human", String(s.needsAttention), `${s.draftRefused} rejected drafts + ${s.noPr} runs without a PR`],
    ["Merged", String(s.merged), "The crew never merges"],
    ["Reviewer verdicts", `${s.reviewerApprove} / ${s.reviewerReject}`, "APPROVE / REJECT"]
  ];
  return `
    <section class="panel">
      <div class="meta-row">
        <div><span class="meta-label">Logical night</span><strong>${escapeHtml(night.date)}</strong></div>
        <div><span class="meta-label">Base branch</span><strong>${escapeHtml(night.baseBranch || "—")}</strong></div>
        <div><span class="meta-label">Real wall-clock span (UTC)</span><strong>${escapeHtml(longTime(s.startedAt))} → ${escapeHtml(longTime(s.endedAt))}</strong></div>
        <div><span class="meta-label">Duration</span><strong>${escapeHtml(humanDuration(s.durationMs))}</strong></div>
        <div><span class="meta-label">Stop</span><strong>${escapeHtml(s.stopReason)} · ${s.errors} errors</strong></div>
        <div><span class="meta-label">Ticks</span><strong>${s.ticks} = ${s.ran} work + ${s.idle} idle heartbeats</strong></div>
      </div>
      <div class="metrics">
        ${metrics
          .map(
            ([label, value, note]) => `<div class="metric">
          <div class="metric-value">${escapeHtml(value)}</div>
          <div class="metric-label">${escapeHtml(label)}</div>
          <div class="metric-note">${escapeHtml(note)}</div>
        </div>`
          )
          .join("")}
      </div>
    </section>`;
}

function renderTimeline(night: NightModel): string {
  const rows: string[] = [];
  for (const tick of night.timeline) {
    if (tick.kind === "idle") {
      rows.push(`<tr class="idle-row"><td>all shift</td><td colspan="6">${escapeHtml(
        `${tick.idleCount} idle heartbeat ticks across the shift (first at ${shortTime(tick.at)}) — the crew was alive and no issue was due; every heartbeat is in the raw log.`
      )}</td></tr>`);
      continue;
    }
    const resumeBits: string[] = [];
    if (tick.nightResume?.restarted) {
      resumeBits.push(
        pill(`CRASH RESUME · skipped ${tick.nightResume.skippedFinished} finished · ${tick.nightResume.pending} pending`, "warn")
      );
    } else if (tick.nightResume) {
      resumeBits.push(`<span class="muted small">same-shift skip: ${tick.nightResume.skippedFinished} finished</span>`);
    }
    if (tick.issueResume) {
      resumeBits.push(
        `<div class="resume-detail"><strong>RESUME ${escapeHtml(tick.issueResume.issueKey)}</strong> from superstep ${tick.issueResume.superstep} · completed: ${escapeHtml(
          tick.issueResume.completed.join(", ")
        )} · next: ${escapeHtml(tick.issueResume.next.join(", "))}</div>`
      );
    }
    const verdict = tick.reviewerVerdict
      ? pill(tick.reviewerVerdict, verdictTone(tick.reviewerVerdict))
      : tick.interrupted
        ? pill("no verdict", "warn")
        : "";
    const gate = tick.gateStatus ? escapeHtml(tick.gateStatus) : "—";
    const sonarAfter = tick.sonarAfter && tick.sonarAfter !== "skipped" ? ` · rule ${escapeHtml(tick.sonarAfter)}` : "";
    const pr = tick.prUrl ? link(tick.prUrl, tick.prNumber ? `#${tick.prNumber}` : "PR") : "—";
    const outcome = tick.outcome ? pill(tick.outcomeLabel ?? tick.outcome, outcomeTone(tick.outcome)) : "";
    rows.push(`<tr class="${tick.interrupted ? "interrupted-row" : ""}">
      <td class="mono">${escapeHtml(shortTime(tick.at))}</td>
      <td><code>${escapeHtml(tick.issueKey ?? "—")}</code>${tick.planPosition ? ` <span class="muted small">pick ${tick.planPosition}</span>` : ""}</td>
      <td><strong>${escapeHtml(tick.rule ? shortRule(tick.rule) : "—")}</strong> <span class="muted small">${escapeHtml(tick.file ?? "")}</span></td>
      <td>${tick.tirionDurationMs !== undefined && tick.tirionDurationMs !== null ? escapeHtml(humanDuration(tick.tirionDurationMs)) : "—"}${tick.characterizeDurationMs ? `<div class="muted small">char ${escapeHtml(humanDuration(tick.characterizeDurationMs))}</div>` : ""}</td>
      <td>${verdict}</td>
      <td>${gate}${sonarAfter} · ${pr}</td>
      <td>${outcome}${resumeBits.length > 0 ? `<div class="resume-bits">${resumeBits.join(" ")}</div>` : ""}</td>
    </tr>`);
  }
  return `
    <section class="panel">
      <h2>Timeline of work ticks</h2>
      <p class="section-note">Every tick that touched an issue. Idle heartbeats are collapsed into one row; normal within-shift skips are not crash resumes.</p>
      <div class="table-wrap">
        <table class="timeline">
          <thead><tr><th>Time (UTC)</th><th>Issue</th><th>Rule / file</th><th>Tirion</th><th>Reviewer</th><th>Gate / PR</th><th>Outcome / resume</th></tr></thead>
          <tbody>${rows.join("")}</tbody>
        </table>
      </div>
    </section>`;
}

function renderPrCard(card: PrCard): string {
  const changed = card.changedFiles.map((file) => `<code>${escapeHtml(file)}</code>`).join(" ");
  const characterization =
    card.characterizationFiles.length > 0
      ? card.characterizationFiles.map((file) => `<code>${escapeHtml(file)}</code>`).join(" ")
      : card.characterizationNote
        ? escapeHtml(card.characterizationNote)
        : "—";
  return `
    <article class="card ${card.ready ? "card-ready" : "card-draft"}">
      <div class="card-head">
        <div>
          ${link(card.prUrl, card.prNumber ? `PR #${card.prNumber}` : "Pull request", "pr-link")}
          ${card.topReady ? pill("Top 3 ready PR", "gold") : ""}
          ${card.ready ? pill("Ready for review", "ok") : pill("Draft — not ready", "bad")}
        </div>
        <div class="mono small">${escapeHtml(card.issueKey)} · ${escapeHtml(card.ruleShort)}</div>
      </div>
      <h3>${escapeHtml(card.message || card.rule)}</h3>
      <div class="kv">
        <div><span class="k">File</span> <code>${escapeHtml(card.file)}</code></div>
        <div><span class="k">Branch</span> <code>${escapeHtml(card.branch)}</code></div>
        <div><span class="k">Gate</span> <strong>${escapeHtml(card.gateStatus)}</strong> · <span class="k">Fixed rule</span> ${escapeHtml(card.sonarAfter ?? "not checked")}</div>
        <div><span class="k">Reviewer</span> ${pill(card.reviewerVerdict, verdictTone(card.reviewerVerdict))} ${escapeHtml(card.reviewerReason || (card.reviewerVerdict === "APPROVE" ? "Approved" : card.reviewerText))}</div>
        <div><span class="k">Review input</span> ${card.reviewInputChars === null ? "no checkpoint" : `${card.reviewInputChars.toLocaleString("en-US")} chars`} ${card.reviewInputTruncated ? pill("truncated at 12k cap", "bad") : ""}</div>
        <div><span class="k">Changed files</span> ${card.changedFileCount} ${changed ? `<div class="file-list">${changed}</div>` : ""}</div>
        <div><span class="k">Characterization tests</span> ${characterization}</div>
        <div><span class="k">Tirion</span> ${escapeHtml(humanDuration(card.tirionDurationMs))}${card.tirionSessionId ? ` · <code>${escapeHtml(card.tirionSessionId)}</code>` : ""}</div>
        <div><span class="k">Note</span> ${escapeHtml(card.note)}</div>
      </div>
      ${card.honestCallout ? `<div class="callout ${card.reviewerVerdict === "REJECT" ? "callout-warn" : ""}">${escapeHtml(card.honestCallout)}</div>` : ""}
      ${card.tirionSummary ? `<details><summary>Tirion's summary</summary><p>${escapeHtml(card.tirionSummary)}</p></details>` : ""}
      <details><summary>Full Reviewer reply</summary><p>${escapeHtml(card.reviewerText || "(empty)")}</p></details>
    </article>`;
}

function renderPrCards(night: NightModel): string {
  if (night.prCards.length === 0) {
    return `<section class="panel"><h2>Pull requests</h2><p class="section-note">No pull requests were opened in this run.</p></section>`;
  }
  return `
    <section class="panel">
      <h2>Pull request cards</h2>
      <p class="section-note">One card per PR opened, in attempt order. Draft PRs stay open for a human and are never marked ready. Top three ready PRs are marked.</p>
      <div class="cards">${night.prCards.map(renderPrCard).join("")}</div>
    </section>`;
}

function renderNeedsHuman(night: NightModel): string {
  if (night.needsHuman.length === 0) {
    return `<section class="panel"><h2>Needs a human</h2><p class="section-note">Nothing needs a human in this run.</p></section>`;
  }
  return `
    <section class="panel">
      <h2>Needs a human</h2>
      <p class="section-note">Every non-fixed outcome with its honest reason, branch, draft PR link if one exists, and a next step.</p>
      <div class="cards">
        ${night.needsHuman
          .map((item) => {
            const characterization =
              item.characterizationFiles.length > 0
                ? item.characterizationFiles.map((file) => `<code>${escapeHtml(file)}</code>`).join(" ")
                : item.characterizationNote
                  ? escapeHtml(item.characterizationNote)
                  : "—";
            return `<article class="card card-needs">
              <div class="card-head">
                <div>${pill(item.outcomeLabel, outcomeTone(item.outcome))} ${item.reviewerVerdict !== "UNKNOWN" ? pill(`Reviewer ${item.reviewerVerdict}`, verdictTone(item.reviewerVerdict)) : ""}</div>
                <div class="mono small">${escapeHtml(item.issueKey)} · ${escapeHtml(item.ruleShort)}</div>
              </div>
              <h3>${escapeHtml(item.message || item.rule)}</h3>
              <div class="kv">
                <div><span class="k">File</span> <code>${escapeHtml(item.file)}</code></div>
                <div><span class="k">Why</span> ${escapeHtml(item.reason)}</div>
                <div><span class="k">Tests</span> ${escapeHtml(item.testsStatus)} · <span class="k">Gate</span> ${escapeHtml(item.gateStatus)}</div>
                <div><span class="k">Branch left behind</span> <code>${escapeHtml(item.branch)}</code></div>
                ${item.draftPrUrl ? `<div><span class="k">Draft PR</span> ${link(item.draftPrUrl, item.draftPrUrl)}</div>` : ""}
                <div><span class="k">Characterization</span> ${characterization}</div>
                <div><span class="k">What a person can do</span> ${escapeHtml(item.nextStep)}</div>
              </div>
            </article>`;
          })
          .join("")}
      </div>
    </section>`;
}

function renderResumeStrip(model: DashboardModel): string {
  const cards: string[] = [];
  for (const night of model.nights) {
    const resume = night.resume;
    if (resume.cleanSpan) {
      const span = resume.cleanSpan;
      cards.push(`<div class="resume-card">
        <div class="resume-title">Clean unattended shift · ${escapeHtml(night.date)} · ${escapeHtml(humanDuration(span.durationMs))}</div>
        <div class="resume-body">
          <div>${escapeHtml(longTime(span.startedAt))} → ${escapeHtml(longTime(span.endedAt))} · process exited on its own (<code>${escapeHtml(span.reason)}</code>) · ${span.errors} errors.</div>
          <div>${span.ticks} ticks = ${span.ran} work ticks + ${span.idle} idle heartbeats. ${resume.withinShiftSkips} within-shift ticks skipped finished issues — not crash resumes.</div>
          <div class="muted small">Finished steps do not repeat.</div>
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
              .join(", ")} — the in-flight step reruns from its checkpoint and is idempotent.</div>`
          : "";
      cards.push(`<div class="resume-card resume-card-crash">
        <div class="resume-title">Pull-the-plug test · logical night ${escapeHtml(night.date)} · restarted after kill</div>
        <div class="resume-body">
          <div><strong>RESUME</strong> at ${escapeHtml(longTime(restarted.at))} · <code>night.resume</code> skipped ${restarted.skippedFinished} finished issue(s), ${restarted.pending} pending.</div>
          ${issueLines ? `<ul>${issueLines}</ul>` : ""}
          ${repeated}
          <div class="muted small">Finished steps do not repeat; the in-flight step reruns from its last checkpoint. One result per issue, no duplicate branch or PR.</div>
        </div>
      </div>`);
    }
  }
  if (cards.length === 0) return "";
  return `
    <section class="panel">
      <h2>Resume evidence</h2>
      <p class="section-note">The clean overnight shift and the separate live pull-the-plug test, kept distinct.</p>
      <div class="resume-grid">${cards.join("")}</div>
    </section>`;
}

function renderCostAndEvidence(night: NightModel): string {
  const links = [
    link(night.evidence.rawLog, "Raw JSONL log"),
    link(night.evidence.plan, "plan.json"),
    link(night.evidence.results, "results/"),
    link(night.evidence.checkpoints, "checkpoints/"),
    night.evidence.morningReport ? link(night.evidence.morningReport, "MORNING_REPORT.md") : "",
    night.evidence.readme ? link(night.evidence.readme, "run README") : "",
    night.evidence.overnightRun ? link(night.evidence.overnightRun, "overnight run notes") : "",
    link(night.evidence.plugTest, "plug-test docs")
  ].filter(Boolean);
  return `
    <section class="panel">
      <h2>Cost and evidence</h2>
      <div class="cost-grid">
        <div class="cost-box">
          <div class="k">Reviewer cost (exact)</div>
          <div class="cost-value">${escapeHtml(usd(night.reviewerCostUsd))}</div>
          <div class="muted small">Sum of <code>reviewer.call.usage.providerReportedCost</code> across ${night.reviewerCalls} call(s).</div>
        </div>
        ${
          night.externalSpend
            ? `<div class="cost-box">
          <div class="k">External spend (measured outside the log)</div>
          <div class="cost-value">~$${escapeHtml(night.externalSpend.amountUsd.toFixed(3))}</div>
          <div class="muted small">${escapeHtml(night.externalSpend.label)} Source: ${link(night.externalSpend.sourceUrl, night.externalSpend.source)}</div>
        </div>`
            : ""
        }
      </div>
      <div class="evidence-links">${links.join(" ")}</div>
    </section>`;
}

function renderNightPanel(night: NightModel, active: boolean): string {
  return `<section class="night-panel" data-night-panel="${escapeHtml(night.date)}"${active ? "" : " hidden"}>
    ${renderSummary(night)}
    ${renderTimeline(night)}
    ${renderPrCards(night)}
    ${renderNeedsHuman(night)}
    ${renderCostAndEvidence(night)}
  </section>`;
}

export function renderDashboardHtml(model: DashboardModel): string {
  const tabs =
    model.nights.length > 1
      ? `<nav class="night-switcher" aria-label="Night switcher">${model.nights
          .map(
            (night) =>
              `<button type="button" class="night-tab${night.date === model.defaultDate ? " active" : ""}" data-night-tab="${escapeHtml(
                night.date
              )}" aria-selected="${night.date === model.defaultDate ? "true" : "false"}">${escapeHtml(night.date)}${
                night.date === "2026-12-22" ? " · plug test" : night.date === "2026-12-21" ? " · 6.5 h shift" : ""
              }</button>`
          )
          .join("")}</nav>`
      : "";
  const panels = model.nights.map((night) => renderNightPanel(night, night.date === model.defaultDate)).join("");
  const switcherScript =
    model.nights.length > 1
      ? `<script>
(function () {
  var tabs = document.querySelectorAll("[data-night-tab]");
  var panels = document.querySelectorAll("[data-night-panel]");
  for (var i = 0; i < tabs.length; i += 1) {
    tabs[i].addEventListener("click", function (event) {
      var date = event.currentTarget.getAttribute("data-night-tab");
      for (var t = 0; t < tabs.length; t += 1) {
        var active = tabs[t] === event.currentTarget;
        tabs[t].classList.toggle("active", active);
        tabs[t].setAttribute("aria-selected", active ? "true" : "false");
      }
      for (var p = 0; p < panels.length; p += 1) {
        panels[p].hidden = panels[p].getAttribute("data-night-panel") !== date;
      }
    });
  }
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
<style>
:root { color-scheme: dark; --bg:#080d1a; --panel:#101a30; --panel2:#0d1628; --border:#24324f; --text:#e8eefc; --muted:#91a3c4; --ok:#3ddc97; --bad:#ff6b7a; --warn:#ffc857; --gold:#ffd166; --accent:#6ea8ff; }
* { box-sizing: border-box; }
body { margin:0; background:radial-gradient(1200px 600px at 15% -10%, #16264a 0%, var(--bg) 60%); color:var(--text); font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; line-height:1.5; }
a { color:var(--accent); text-decoration:none; }
a:hover { text-decoration:underline; }
code, .mono { font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:0.88em; }
.wrap { max-width:1180px; margin:0 auto; padding:28px 20px 60px; min-width:0; }
header.top { display:flex; flex-wrap:wrap; gap:16px; align-items:flex-end; justify-content:space-between; margin-bottom:18px; }
.brand h1 { margin:0; font-size:clamp(26px,4vw,40px); letter-spacing:-0.02em; }
.brand p { margin:6px 0 0; color:var(--muted); }
.brand .tag { color:var(--gold); font-weight:600; }
.top-links { display:flex; gap:14px; flex-wrap:wrap; font-size:14px; }
.night-switcher { display:flex; gap:8px; flex-wrap:wrap; margin:14px 0 18px; }
.night-tab { background:var(--panel2); color:var(--muted); border:1px solid var(--border); border-radius:999px; padding:8px 14px; font-size:14px; cursor:pointer; }
.night-tab.active { color:#08101f; background:var(--accent); border-color:var(--accent); font-weight:700; }
.panel { background:linear-gradient(180deg, rgba(18,30,56,0.92), rgba(13,22,40,0.92)); border:1px solid var(--border); border-radius:16px; padding:20px; margin:16px 0; box-shadow:0 10px 30px rgba(0,0,0,0.18); min-width:0; }
h2 { margin:0 0 6px; font-size:20px; }
h3 { margin:8px 0 12px; font-size:16px; line-height:1.35; }
.section-note { margin:0 0 14px; color:var(--muted); font-size:14px; }
.meta-row { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,190px),1fr)); gap:10px 18px; padding-bottom:14px; border-bottom:1px solid var(--border); margin-bottom:16px; font-size:13px; }
.meta-label { display:block; color:var(--muted); text-transform:uppercase; letter-spacing:0.06em; font-size:11px; margin-bottom:2px; }
.metrics { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,160px),1fr)); gap:12px; }
.metric { background:var(--panel2); border:1px solid var(--border); border-radius:12px; padding:14px; }
.metric-value { font-size:30px; font-weight:800; letter-spacing:-0.02em; }
.metric-label { font-weight:700; margin-top:2px; }
.metric-note { color:var(--muted); font-size:12px; margin-top:4px; }
.table-wrap { overflow-x:auto; }
table.timeline { width:100%; border-collapse:collapse; font-size:13px; }
.timeline th { text-align:left; color:var(--muted); font-size:11px; text-transform:uppercase; letter-spacing:0.05em; border-bottom:1px solid var(--border); padding:8px 10px; white-space:nowrap; }
.timeline td { vertical-align:top; border-bottom:1px solid rgba(36,50,79,0.6); padding:9px 10px; }
.timeline tr:last-child td { border-bottom:none; }
.idle-row td { color:var(--muted); font-style:italic; background:rgba(13,22,40,0.5); }
.interrupted-row td { background:rgba(255,200,87,0.05); }
.resume-bits { margin-top:5px; display:flex; flex-direction:column; gap:4px; }
.resume-detail { font-size:12px; color:var(--warn); }
.pill { display:inline-block; border-radius:999px; padding:2px 8px; font-size:11px; font-weight:700; border:1px solid var(--border); margin:1px 4px 1px 0; white-space:nowrap; }
.pill-ok { color:#062316; background:var(--ok); border-color:var(--ok); }
.pill-bad { color:#2b060b; background:var(--bad); border-color:var(--bad); }
.pill-warn { color:#2a1d00; background:var(--warn); border-color:var(--warn); }
.pill-gold { color:#2a1d00; background:var(--gold); border-color:var(--gold); }
.pill-muted, .pill-neutral { color:var(--text); background:var(--panel2); }
.cards { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr)); gap:14px; }
.card { background:var(--panel2); border:1px solid var(--border); border-radius:14px; padding:16px; }
.card-ready { border-top:3px solid var(--ok); }
.card-draft, .card-needs { border-top:3px solid var(--bad); }
.card-head { display:flex; justify-content:space-between; gap:10px; flex-wrap:wrap; align-items:center; }
.pr-link { font-size:18px; font-weight:800; margin-right:6px; }
.kv { display:flex; flex-direction:column; gap:6px; font-size:13px; }
.k { color:var(--muted); }
.small { font-size:12px; }
.muted { color:var(--muted); }
.file-list { margin-top:3px; display:flex; gap:6px; flex-wrap:wrap; }
.kv code, .timeline code, .resume-card code { overflow-wrap:anywhere; }
.callout { margin-top:12px; padding:10px 12px; border-radius:10px; background:rgba(110,168,255,0.1); border:1px solid rgba(110,168,255,0.35); font-size:13px; }
.callout-warn { background:rgba(255,107,122,0.1); border-color:rgba(255,107,122,0.45); }
details { margin-top:10px; font-size:13px; }
summary { cursor:pointer; color:var(--accent); }
details p { margin:8px 0 0; color:var(--muted); white-space:pre-wrap; }
.resume-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr)); gap:14px; }
.resume-card { background:var(--panel2); border:1px solid var(--border); border-radius:14px; padding:16px; font-size:13px; }
.resume-card-crash { border-left:4px solid var(--warn); }
.resume-title { font-weight:800; margin-bottom:8px; }
.resume-body { display:flex; flex-direction:column; gap:6px; }
.resume-body ul { margin:4px 0; padding-left:18px; }
.cost-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr)); gap:14px; margin-bottom:14px; }
.cost-box { background:var(--panel2); border:1px solid var(--border); border-radius:12px; padding:14px; }
.cost-value { font-size:26px; font-weight:800; margin:3px 0; }
.evidence-links { display:flex; flex-wrap:wrap; gap:10px 16px; font-size:14px; }
footer { color:var(--muted); font-size:12px; text-align:center; margin-top:24px; }
[hidden] { display:none !important; }
@media (max-width:640px) { .wrap { padding:18px 12px 40px; } .panel { padding:14px; } }
</style>
</head>
<body>
<div class="wrap">
<header class="top">
  <div class="brand">
    <h1>Night Shift Crew — Morning Dashboard</h1>
    <p><span class="tag">Tirion fixes. Omega keeps going. SonarQube decides.</span> A static one-page report from the committed run artifacts.</p>
  </div>
  <div class="top-links">
    ${link(`${model.repoUrl}`, model.repoName, "repo-link")}
    ${link(`${model.repoUrl}/blob/main/runs/README.md`, "runs/ evidence")}
  </div>
</header>
${tabs}
${panels}
${renderResumeStrip(model)}
<footer>
  Deterministic static HTML generated from <code>runs/</code> by <code>npm run dashboard</code>. No LLM, no server, no external CDN, no secrets, no private paths. The crew never merges.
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
