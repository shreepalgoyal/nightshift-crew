import type { Config } from "../config.js";

export interface SonarIssue {
  key: string;
  rule: string;
  message: string;
  component: string;
  line?: number;
  severity?: string;
  type?: string;
}

export interface NightIssue {
  key: string;
  rule: string;
  message: string;
  file: string;
  line: number;
  severity: string;
  type: string;
}

export interface GateCondition {
  metricKey: string;
  status: string;
  actualValue?: string;
  errorThreshold?: string;
}

export interface GateStatus {
  status: "OK" | "ERROR" | "NONE" | string;
  conditions: GateCondition[];
}

/** A rule message that mentions one of these is never handed to an autonomous fixer. */
const RISKY = /secret|password|credential|token|private key|sql injection|xss|cors|csrf|vulnerab/i;

export function isSafeToFix(issue: SonarIssue): boolean {
  if (issue.type === "SECURITY_HOTSPOT" || issue.type === "VULNERABILITY") return false;
  if (!issue.component.includes(":")) return false;
  return !RISKY.test(`${issue.rule} ${issue.message}`);
}

export function normalizeIssue(issue: SonarIssue): NightIssue {
  const file = issue.component.includes(":")
    ? issue.component.slice(issue.component.indexOf(":") + 1)
    : issue.component;
  return {
    key: issue.key,
    rule: issue.rule,
    message: issue.message,
    file,
    line: issue.line ?? 0,
    severity: issue.severity ?? "MINOR",
    type: issue.type ?? "CODE_SMELL"
  };
}

function authHeader(config: Config): Record<string, string> {
  const token = Buffer.from(`${config.sonar.token}:`).toString("base64");
  return { Authorization: `Basic ${token}` };
}

export interface IssueSearchResult {
  issues: SonarIssue[];
  total: number;
}

export async function listIssuesWithTotal(config: Config, limit: number): Promise<IssueSearchResult> {
  if (config.mock) {
    const issues: SonarIssue[] = [
      {
        key: "mock-issue-1",
        rule: "typescript:S3776",
        message: "Refactor this function to reduce its Cognitive Complexity from 21 to the 15 allowed.",
        component: `${config.sonar.projectKey || "mock"}:src/greet.ts`,
        line: 12,
        severity: "CRITICAL",
        type: "CODE_SMELL"
      },
      {
        key: "mock-issue-2",
        rule: "typescript:S3358",
        message: "Extract this nested ternary operation into an independent statement.",
        component: `${config.sonar.projectKey || "mock"}:src/format.ts`,
        line: 4,
        severity: "MAJOR",
        type: "CODE_SMELL"
      },
      {
        key: "mock-issue-3",
        rule: "typescript:S3776",
        message: "Refactor this function to reduce its Cognitive Complexity from 21 to the 15 allowed.",
        component: `${config.sonar.projectKey || "mock"}:src/report.ts`,
        line: 30,
        severity: "MAJOR",
        type: "CODE_SMELL"
      }
    ];
    return { issues, total: issues.length };
  }

  if (!config.sonar.token || !config.sonar.projectKey) {
    throw new Error("SONAR_TOKEN and SONAR_PROJECT_KEY are required to scan issues");
  }

  const params = new URLSearchParams({
    componentKeys: config.sonar.projectKey,
    statuses: "OPEN,CONFIRMED",
    types: "BUG,CODE_SMELL",
    ps: String(Math.min(Math.max(limit * 4, 20), 100)),
    p: "1",
    s: "SEVERITY",
    asc: "false"
  });
  if (config.sonar.organization) params.set("organization", config.sonar.organization);

  const response = await fetch(`${config.sonar.hostUrl}/api/issues/search?${params}`, {
    headers: authHeader(config)
  });
  if (!response.ok) {
    throw new Error(`SonarQube issue search failed: ${response.status} ${await response.text()}`);
  }
  const body = (await response.json()) as { issues?: SonarIssue[]; total?: number };
  const issues = body.issues ?? [];
  return { issues, total: typeof body.total === "number" ? body.total : issues.length };
}

export async function listIssues(config: Config, limit: number): Promise<SonarIssue[]> {
  return (await listIssuesWithTotal(config, limit)).issues;
}

/** Which analysis SonarQube should answer for: a branch gate or a pull request's analysis. */
export interface GateTarget {
  branch?: string;
  pullRequest?: string | number;
}

function targetParams(target: GateTarget): URLSearchParams {
  const params = new URLSearchParams();
  if (target.pullRequest !== undefined && target.pullRequest !== null && String(target.pullRequest) !== "") {
    params.set("pullRequest", String(target.pullRequest));
  } else if (target.branch) {
    params.set("branch", target.branch);
  }
  return params;
}

export async function getGateStatus(config: Config, target: GateTarget = {}): Promise<GateStatus> {
  if (config.mock) {
    return { status: "OK", conditions: [] };
  }
  if (!config.sonar.token || !config.sonar.projectKey) {
    throw new Error("SONAR_TOKEN and SONAR_PROJECT_KEY are required to read the quality gate");
  }
  const params = new URLSearchParams({ projectKey: config.sonar.projectKey });
  for (const [key, value] of targetParams(target)) params.set(key, value);
  // Note: the endpoint is /api/qualitygates/project_status (no hyphen); the hyphenated path 404s.
  const response = await fetch(`${config.sonar.hostUrl}/api/qualitygates/project_status?${params}`, {
    headers: authHeader(config)
  });
  if (!response.ok) {
    throw new Error(`SonarQube quality gate request failed: ${response.status} ${await response.text()}`);
  }
  const body = (await response.json()) as {
    projectStatus?: { status?: string; conditions?: GateCondition[] };
  };
  return {
    status: body.projectStatus?.status ?? "NONE",
    conditions: body.projectStatus?.conditions ?? []
  };
}

/**
 * `sonar_after` re-query: count the fixed rule still reported for this component on the same
 * analysis (the draft PR's ref or the branch). Zero means the rule is no longer reported.
 */
export async function countRuleIssues(
  config: Config,
  rule: string,
  file: string,
  target: GateTarget
): Promise<number> {
  if (config.mock) return 0;
  if (!config.sonar.token || !config.sonar.projectKey) {
    throw new Error("SONAR_TOKEN and SONAR_PROJECT_KEY are required to re-query the rule");
  }
  const params = new URLSearchParams({
    componentKeys: `${config.sonar.projectKey}:${file}`,
    rules: rule,
    statuses: "OPEN,CONFIRMED",
    ps: "1",
    p: "1"
  });
  for (const [key, value] of targetParams(target)) params.set(key, value);
  const response = await fetch(`${config.sonar.hostUrl}/api/issues/search?${params}`, {
    headers: authHeader(config)
  });
  if (!response.ok) {
    throw new Error(`SonarQube rule re-query failed: ${response.status} ${await response.text()}`);
  }
  const body = (await response.json()) as { total?: number };
  return typeof body.total === "number" ? body.total : 0;
}

/**
 * Poll the analysis's quality gate until it leaves NONE (analysis arrived) or the deadline passes.
 * Pull-request mode reads the draft PR's analysis; branch mode reads the branch analysis.
 */
export async function waitForGate(
  config: Config,
  target: GateTarget,
  { timeoutMs = 8 * 60_000, intervalMs = 20_000 } = {}
): Promise<GateStatus> {
  const deadline = Date.now() + timeoutMs;
  let last: GateStatus = { status: "NONE", conditions: [] };
  for (;;) {
    try {
      last = await getGateStatus(config, target);
      if (last.status !== "NONE") return last;
    } catch {
      // A transient API error is not a verdict: keep polling until the deadline.
    }
    if (Date.now() + intervalMs > deadline) return last;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
