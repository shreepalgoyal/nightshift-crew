import { resolve } from "node:path";

/** SonarQube Cloud region → web API host. The crew defaults to US (`SONAR_REGION=us`). */
export const SONAR_HOSTS = {
  eu: "https://sonarcloud.io",
  us: "https://sonarqube.us",
  au: "https://sonarqube.au"
} as const;
export type SonarRegion = keyof typeof SONAR_HOSTS;
export const DEFAULT_SONAR_REGION: SonarRegion = "us";
/** `pullRequest` reads the gate of the draft PR's analysis (works on the Free plan); `branch` reads a branch gate (needs paid/OSS plan). */
export type GateMode = "pullRequest" | "branch";
export const DEFAULT_GATE_MODE: GateMode = "pullRequest";

export interface Config {
  repoRoot: string;
  runsDir: string;
  stateDir: string;
  /** Model used by the Reviewer agent, always `vendor:model` (or `echo` for mock mode). */
  model: string;
  reviewerModel: string;
  tirionBin: string;
  tirionTimeoutMs: number;
  tirionRetries: number;
  stepDelayMs: number;
  mock: boolean;
  sonar: {
    hostUrl: string;
    region: string;
    gateMode: GateMode;
    token: string;
    projectKey: string;
    organization: string;
  };
  github: { repo: string; defaultBranch: string };
  testCommand: string;
  coverageGuard: boolean;
  lcovPath: string;
  maxIssues: number;
  /** Total issues one night may attempt, including replacements pulled in after failures. */
  maxAttempts: number;
  maxPrs: number;
  /**
   * Sonar issue keys to leave out of every plan. Used to keep validation runs out of a fresh
   * overnight plan; comma-separated via NIGHTSHIFT_EXCLUDE_ISSUE_KEYS.
   */
  excludeIssueKeys: string[];
  /** Maximum pending issues to process per run; 0 means unlimited. */
  issuesPerRun: number;
  /** Delay in ms between processed issues; 0 means no delay. */
  issueSpacingMs: number;
  intervalMs: number;
  pollMs: number;
  gateTimeoutMs: number;
  gateIntervalMs: number;
  slackWebhook: string;
  discordWebhook: string;
  lockStaleMs: number;
}

function loadEnvFile(): void {
  try {
    process.loadEnvFile?.();
  } catch {
    // No .env file present — environment variables are used as-is.
  }
}

loadEnvFile();

const env = (key: string, fallback = ""): string => process.env[key]?.trim() || fallback;
const num = (key: string, fallback: number): number => {
  const raw = process.env[key];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
};
const bool = (key: string, fallback: boolean): boolean => {
  const raw = process.env[key]?.trim().toLowerCase();
  if (!raw) return fallback;
  return ["1", "true", "yes", "on"].includes(raw);
};

export const DEFAULT_MODEL = "echo";
export const DEFAULT_INTERVAL_MS = 15 * 60_000;
export const DEFAULT_POLL_MS = 60_000;

function trimTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end -= 1;
  return url.slice(0, end);
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const repoRoot = resolve(overrides.repoRoot ?? env("NIGHTSHIFT_REPO_ROOT", process.cwd()));
  const mock = overrides.mock ?? bool("NIGHTSHIFT_MOCK", false);
  const model = overrides.model ?? (mock ? DEFAULT_MODEL : env("OMEGA_MODEL", ""));
  const reviewerModel = overrides.reviewerModel ?? (mock ? DEFAULT_MODEL : env("NIGHTSHIFT_REVIEWER_MODEL", model));
  const region = env("SONAR_REGION", DEFAULT_SONAR_REGION).toLowerCase();
  const regionHost = SONAR_HOSTS[region as SonarRegion] ?? SONAR_HOSTS[DEFAULT_SONAR_REGION];
  const gateMode: GateMode = env("NIGHTSHIFT_GATE_MODE", DEFAULT_GATE_MODE).toLowerCase() === "branch" ? "branch" : DEFAULT_GATE_MODE;
  const maxIssues = num("NIGHTSHIFT_MAX_ISSUES", 8);

  const config: Config = {
    repoRoot,
    runsDir: resolve(repoRoot, env("NIGHTSHIFT_RUNS_DIR", "runs")),
    stateDir: resolve(repoRoot, env("NIGHTSHIFT_STATE_DIR", ".omega")),
    model,
    reviewerModel,
    tirionBin: env("TIRION_BIN", "tirion"),
    tirionTimeoutMs: num("TIRION_TIMEOUT_MS", 20 * 60_000),
    tirionRetries: num("TIRION_RETRIES", 2),
    stepDelayMs: num("NIGHTSHIFT_STEP_DELAY_MS", 0),
    mock,
    sonar: {
      hostUrl: trimTrailingSlashes(env("SONAR_HOST_URL", regionHost)),
      region,
      gateMode,
      token: env("SONAR_TOKEN"),
      projectKey: env("SONAR_PROJECT_KEY"),
      organization: env("SONAR_ORGANIZATION")
    },
    github: {
      repo: env("GITHUB_REPO", env("GITHUB_REPOSITORY", "")),
      defaultBranch: env("GITHUB_DEFAULT_BRANCH", "main")
    },
    testCommand: env("NIGHTSHIFT_TEST_COMMAND", "npm run test:coverage --silent"),
    coverageGuard: bool("NIGHTSHIFT_COVERAGE_GUARD", true),
    lcovPath: env("NIGHTSHIFT_LCOV_PATH", "coverage/lcov.info"),
    maxIssues,
    maxAttempts: num("NIGHTSHIFT_MAX_ATTEMPTS", maxIssues * 2),
    maxPrs: num("NIGHTSHIFT_MAX_PRS", 3),
    excludeIssueKeys: env("NIGHTSHIFT_EXCLUDE_ISSUE_KEYS")
      .split(",")
      .map((key) => key.trim())
      .filter(Boolean),
    issuesPerRun: num("NIGHTSHIFT_ISSUES_PER_RUN", 0),
    issueSpacingMs: num("NIGHTSHIFT_ISSUE_SPACING_MS", 0),
    intervalMs: num("NIGHTSHIFT_INTERVAL_MS", DEFAULT_INTERVAL_MS),
    pollMs: num("NIGHTSHIFT_POLL_MS", DEFAULT_POLL_MS),
    gateTimeoutMs: num("NIGHTSHIFT_GATE_TIMEOUT_MS", 10 * 60_000),
    gateIntervalMs: num("NIGHTSHIFT_GATE_INTERVAL_MS", 20_000),
    slackWebhook: env("SLACK_WEBHOOK_URL"),
    discordWebhook: env("DISCORD_WEBHOOK_URL"),
    lockStaleMs: num("NIGHTSHIFT_LOCK_STALE_MS", 20 * 60_000)
  };

  return { ...config, ...overrides };
}

/** Configuration problems that would make a live night fail. Empty list means good to go. */
export function validateLiveConfig(config: Config): string[] {
  const problems: string[] = [];
  if (config.mock) return problems;
  if (!config.model || config.model === DEFAULT_MODEL) {
    problems.push("OMEGA_MODEL must be set to a real `vendor:model` for live runs (e.g. openrouter:openai/gpt-4o-mini).");
  } else if (!/^[a-z0-9_.-]+:.+/i.test(config.model)) {
    problems.push(`OMEGA_MODEL must look like vendor:model (got '${config.model}').`);
  }
  if (!config.sonar.token) problems.push("SONAR_TOKEN is required for live runs.");
  if (!(config.sonar.region in SONAR_HOSTS)) {
    problems.push(`SONAR_REGION must be one of ${Object.keys(SONAR_HOSTS).join(", ")} (got '${config.sonar.region}'; the US host is used as fallback).`);
  }
  if (!config.sonar.projectKey) problems.push("SONAR_PROJECT_KEY is required for live runs.");
  if (!config.github.repo) problems.push("GITHUB_REPO (owner/name) is required for live runs.");
  return problems;
}
