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

export async function listIssues(config: Config, limit: number): Promise<SonarIssue[]> {
  if (config.mock) {
    return [
      {
        key: "mock-issue-1",
        rule: "typescript:S1854",
        message: "Remove this useless assignment to local variable \"unused\".",
        component: `${config.sonar.projectKey || "mock"}:src/greet.ts`,
        line: 12,
        severity: "MAJOR",
        type: "CODE_SMELL"
      },
      {
        key: "mock-issue-2",
        rule: "typescript:S6582",
        message: "Prefer using an optional chain expression instead, as it's more concise and easier to read.",
        component: `${config.sonar.projectKey || "mock"}:src/format.ts`,
        line: 4,
        severity: "MINOR",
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
    s: "severity",
    asc: "false"
  });
  if (config.sonar.organization) params.set("organization", config.sonar.organization);

  const response = await fetch(`${config.sonar.hostUrl}/api/issues/search?${params}`, {
    headers: authHeader(config)
  });
  if (!response.ok) {
    throw new Error(`SonarQube issue search failed: ${response.status} ${await response.text()}`);
  }
  const body = (await response.json()) as { issues?: SonarIssue[] };
  return body.issues ?? [];
}

export async function getGateStatus(config: Config, branch?: string): Promise<GateStatus> {
  if (config.mock) {
    return { status: "OK", conditions: [] };
  }
  if (!config.sonar.token || !config.sonar.projectKey) {
    throw new Error("SONAR_TOKEN and SONAR_PROJECT_KEY are required to read the quality gate");
  }
  const params = new URLSearchParams({ projectKey: config.sonar.projectKey });
  if (branch) params.set("branch", branch);
  const response = await fetch(`${config.sonar.hostUrl}/api/quality-gates/project_status?${params}`, {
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
 * Poll the branch's quality gate until it leaves NONE (analysis arrived) or the deadline passes.
 * SonarQube Cloud analyses the branch after the push through the repo's workflow.
 */
export async function waitForGate(
  config: Config,
  branch: string,
  { timeoutMs = 8 * 60_000, intervalMs = 20_000 } = {}
): Promise<GateStatus> {
  const deadline = Date.now() + timeoutMs;
  let last: GateStatus = { status: "NONE", conditions: [] };
  for (;;) {
    try {
      last = await getGateStatus(config, branch);
      if (last.status !== "NONE") return last;
    } catch {
      // A transient API error is not a verdict: keep polling until the deadline.
    }
    if (Date.now() + intervalMs > deadline) return last;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
