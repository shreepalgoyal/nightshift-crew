import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_INTERVAL_MS, DEFAULT_POLL_MS, loadConfig, validateLiveConfig } from "./config.js";

const ENV_KEYS = [
  "OMEGA_MODEL",
  "NIGHTSHIFT_MOCK",
  "NIGHTSHIFT_REPO_ROOT",
  "NIGHTSHIFT_RUNS_DIR",
  "NIGHTSHIFT_STATE_DIR",
  "NIGHTSHIFT_REVIEWER_MODEL",
  "NIGHTSHIFT_STEP_DELAY_MS",
  "NIGHTSHIFT_TEST_COMMAND",
  "NIGHTSHIFT_COVERAGE_GUARD",
  "NIGHTSHIFT_LCOV_PATH",
  "NIGHTSHIFT_MAX_ISSUES",
  "NIGHTSHIFT_MAX_PRS",
  "NIGHTSHIFT_EXCLUDE_ISSUE_KEYS",
  "NIGHTSHIFT_ISSUES_PER_RUN",
  "NIGHTSHIFT_ISSUE_SPACING_MS",
  "NIGHTSHIFT_INTERVAL_MS",
  "NIGHTSHIFT_POLL_MS",
  "NIGHTSHIFT_GATE_TIMEOUT_MS",
  "NIGHTSHIFT_GATE_INTERVAL_MS",
  "NIGHTSHIFT_LOCK_STALE_MS",
  "TIRION_BIN",
  "TIRION_TIMEOUT_MS",
  "TIRION_RETRIES",
  "SONAR_REGION",
  "SONAR_HOST_URL",
  "SONAR_TOKEN",
  "SONAR_PROJECT_KEY",
  "SONAR_ORGANIZATION",
  "NIGHTSHIFT_GATE_MODE",
  "GITHUB_REPO",
  "GITHUB_REPOSITORY",
  "GITHUB_DEFAULT_BRANCH",
  "SLACK_WEBHOOK_URL",
  "DISCORD_WEBHOOK_URL"
];

beforeEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
  delete process.env.GITHUB_REPOSITORY;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("loadConfig", () => {
  it("uses mock-friendly defaults when NIGHTSHIFT_MOCK is set", () => {
    vi.stubEnv("NIGHTSHIFT_MOCK", "true");
    const config = loadConfig({ repoRoot: "/tmp/nightshift-config-test" });
    expect(config.mock).toBe(true);
    expect(config.model).toBe("echo");
    expect(config.reviewerModel).toBe("echo");
    expect(config.runsDir).toBe("/tmp/nightshift-config-test/runs");
    expect(config.stateDir).toBe("/tmp/nightshift-config-test/.omega");
    expect(config.intervalMs).toBe(DEFAULT_INTERVAL_MS);
    expect(config.pollMs).toBe(DEFAULT_POLL_MS);
    expect(config.tirionBin).toBe("tirion");
    expect(config.tirionRetries).toBe(2);
    expect(config.maxIssues).toBe(8);
    expect(config.maxPrs).toBe(3);
    expect(config.excludeIssueKeys).toEqual([]);
    expect(config.issuesPerRun).toBe(0);
    expect(config.issueSpacingMs).toBe(0);
    expect(config.sonar.hostUrl).toBe("https://sonarqube.us");
    expect(config.sonar.region).toBe("us");
    expect(config.sonar.gateMode).toBe("pullRequest");
    expect(config.coverageGuard).toBe(true);
    expect(config.lcovPath).toBe("coverage/lcov.info");
    expect(config.testCommand).toBe("npm run test:coverage --silent");
  });

  it("maps SONAR_REGION to the regional host and lets SONAR_HOST_URL override it", () => {
    vi.stubEnv("SONAR_REGION", "EU");
    expect(loadConfig({ repoRoot: "/tmp/nightshift-config-test" }).sonar.hostUrl).toBe("https://sonarcloud.io");
    vi.stubEnv("SONAR_REGION", "au");
    expect(loadConfig({ repoRoot: "/tmp/nightshift-config-test" }).sonar.hostUrl).toBe("https://sonarqube.au");
    vi.stubEnv("SONAR_HOST_URL", "https://sonar.internal.test/");
    expect(loadConfig({ repoRoot: "/tmp/nightshift-config-test" }).sonar).toMatchObject({
      hostUrl: "https://sonar.internal.test",
      region: "au"
    });
  });

  it("selects branch gate mode only when asked", () => {
    expect(loadConfig({ repoRoot: "/tmp/nightshift-config-test" }).sonar.gateMode).toBe("pullRequest");
    vi.stubEnv("NIGHTSHIFT_GATE_MODE", "branch");
    expect(loadConfig({ repoRoot: "/tmp/nightshift-config-test" }).sonar.gateMode).toBe("branch");
  });

  it("reads coverage guard settings and test command from the environment", () => {
    vi.stubEnv("NIGHTSHIFT_COVERAGE_GUARD", "false");
    vi.stubEnv("NIGHTSHIFT_LCOV_PATH", "tmp/custom-lcov.info");
    vi.stubEnv("NIGHTSHIFT_TEST_COMMAND", "node --test");
    const config = loadConfig({ repoRoot: "/tmp/nightshift-config-test" });
    expect(config.coverageGuard).toBe(false);
    expect(config.lcovPath).toBe("tmp/custom-lcov.info");
    expect(config.testCommand).toBe("node --test");
    vi.stubEnv("NIGHTSHIFT_EXCLUDE_ISSUE_KEYS", " key-1, key-2 ,");
    expect(loadConfig({ repoRoot: "/tmp/nightshift-config-test" }).excludeIssueKeys).toEqual(["key-1", "key-2"]);
  });

  it("keeps mock mode offline even when live models are set in the environment", () => {
    vi.stubEnv("NIGHTSHIFT_MOCK", "true");
    vi.stubEnv("OMEGA_MODEL", "openrouter:openai/gpt-4o-mini");
    vi.stubEnv("NIGHTSHIFT_REVIEWER_MODEL", "openrouter:openai/gpt-4o-mini");
    const config = loadConfig({ repoRoot: "/tmp/nightshift-config-test" });
    expect(config.mock).toBe(true);
    expect(config.model).toBe("echo");
    expect(config.reviewerModel).toBe("echo");
  });

  it("leaves the live model unset instead of silently falling back to echo", () => {
    const config = loadConfig({ repoRoot: "/tmp/nightshift-config-test" });
    expect(config.mock).toBe(false);
    expect(config.model).toBe("");
  });

  it("reads limits, timeouts and paths from the environment", () => {
    vi.stubEnv("OMEGA_MODEL", "openrouter:openai/gpt-4o-mini");
    vi.stubEnv("NIGHTSHIFT_REVIEWER_MODEL", "openrouter:openai/gpt-4o-mini");
    vi.stubEnv("TIRION_BIN", "/opt/tirion");
    vi.stubEnv("TIRION_TIMEOUT_MS", "12345");
    vi.stubEnv("TIRION_RETRIES", "0");
    vi.stubEnv("NIGHTSHIFT_MAX_ISSUES", "4");
    vi.stubEnv("NIGHTSHIFT_MAX_PRS", "2");
    vi.stubEnv("NIGHTSHIFT_ISSUES_PER_RUN", "2");
    vi.stubEnv("NIGHTSHIFT_ISSUE_SPACING_MS", "250");
    vi.stubEnv("NIGHTSHIFT_INTERVAL_MS", "60000");
    vi.stubEnv("NIGHTSHIFT_POLL_MS", "5000");
    vi.stubEnv("NIGHTSHIFT_GATE_TIMEOUT_MS", "9000");
    vi.stubEnv("NIGHTSHIFT_GATE_INTERVAL_MS", "1000");
    vi.stubEnv("NIGHTSHIFT_STEP_DELAY_MS", "50");
    vi.stubEnv("NIGHTSHIFT_LOCK_STALE_MS", "4000");
    vi.stubEnv("NIGHTSHIFT_TEST_COMMAND", "node --test");
    vi.stubEnv("SONAR_REGION", "us");
    vi.stubEnv("SONAR_HOST_URL", "https://sonar.example.test///");
    vi.stubEnv("NIGHTSHIFT_GATE_MODE", "branch");
    vi.stubEnv("SONAR_TOKEN", "tok");
    vi.stubEnv("SONAR_PROJECT_KEY", "proj");
    vi.stubEnv("SONAR_ORGANIZATION", "org");
    vi.stubEnv("GITHUB_REPO", "owner/repo");
    vi.stubEnv("GITHUB_DEFAULT_BRANCH", "trunk");
    vi.stubEnv("SLACK_WEBHOOK_URL", "https://hooks.slack.test/x");
    vi.stubEnv("DISCORD_WEBHOOK_URL", "https://discord.test/y");
    vi.stubEnv("NIGHTSHIFT_RUNS_DIR", "logs/runs");
    vi.stubEnv("NIGHTSHIFT_STATE_DIR", "state");

    const config = loadConfig({ repoRoot: "/tmp/nightshift-config-test" });
    expect(config.model).toBe("openrouter:openai/gpt-4o-mini");
    expect(config.reviewerModel).toBe("openrouter:openai/gpt-4o-mini");
    expect(config.tirionBin).toBe("/opt/tirion");
    expect(config.tirionTimeoutMs).toBe(12345);
    expect(config.tirionRetries).toBe(0);
    expect(config.coverageGuard).toBe(true);
    expect(config.lcovPath).toBe("coverage/lcov.info");
    expect(config.maxIssues).toBe(4);
    expect(config.maxPrs).toBe(2);
    expect(config.issuesPerRun).toBe(2);
    expect(config.issueSpacingMs).toBe(250);
    expect(config.intervalMs).toBe(60_000);
    expect(config.pollMs).toBe(5_000);
    expect(config.gateTimeoutMs).toBe(9_000);
    expect(config.gateIntervalMs).toBe(1_000);
    expect(config.stepDelayMs).toBe(50);
    expect(config.lockStaleMs).toBe(4_000);
    expect(config.testCommand).toBe("node --test");
    expect(config.sonar).toEqual({
      hostUrl: "https://sonar.example.test",
      region: "us",
      gateMode: "branch",
      token: "tok",
      projectKey: "proj",
      organization: "org"
    });
    expect(config.github).toEqual({ repo: "owner/repo", defaultBranch: "trunk" });
    expect(config.slackWebhook).toBe("https://hooks.slack.test/x");
    expect(config.discordWebhook).toBe("https://discord.test/y");
    expect(config.runsDir).toBe("/tmp/nightshift-config-test/logs/runs");
    expect(config.stateDir).toBe("/tmp/nightshift-config-test/state");
  });

  it("ignores non-numeric numbers and falls back to defaults", () => {
    vi.stubEnv("NIGHTSHIFT_MAX_PRS", "many");
    const config = loadConfig({ repoRoot: "/tmp/nightshift-config-test" });
    expect(config.maxPrs).toBe(3);
  });

  it("uses GITHUB_REPOSITORY when GITHUB_REPO is absent and falls back for the reviewer model", () => {
    vi.stubEnv("GITHUB_REPOSITORY", "octo/demo");
    vi.stubEnv("OMEGA_MODEL", "openai:gpt-x");
    const config = loadConfig({ repoRoot: "/tmp/nightshift-config-test" });
    expect(config.github.repo).toBe("octo/demo");
    expect(config.reviewerModel).toBe("openai:gpt-x");
  });

  it("applies explicit overrides last", () => {
    const config = loadConfig({
      repoRoot: "/tmp/override",
      mock: true,
      model: "echo",
      maxIssues: 1,
      intervalMs: 5
    });
    expect(config.repoRoot).toBe("/tmp/override");
    expect(config.mock).toBe(true);
    expect(config.model).toBe("echo");
    expect(config.maxIssues).toBe(1);
    expect(config.intervalMs).toBe(5);
  });
});

describe("validateLiveConfig", () => {
  const live = (overrides: Record<string, unknown> = {}) =>
    loadConfig({
      repoRoot: "/tmp/nightshift-config-test",
      model: "openai:gpt-x",
      sonar: { hostUrl: "https://sonarqube.us", region: "us", gateMode: "pullRequest", token: "t", projectKey: "p", organization: "" },
      github: { repo: "owner/repo", defaultBranch: "main" },
      ...overrides
    });

  it("accepts mock mode without any credentials", () => {
    expect(validateLiveConfig(loadConfig({ repoRoot: "/tmp/x", mock: true }))).toEqual([]);
  });

  it("accepts a complete live configuration", () => {
    expect(validateLiveConfig(live())).toEqual([]);
  });

  it("reports every missing live setting", () => {
    const problems = validateLiveConfig(loadConfig({ repoRoot: "/tmp/x", mock: false, model: "" }));
    expect(problems.join("\n")).toMatch(/OMEGA_MODEL/);
    expect(problems.join("\n")).toMatch(/SONAR_TOKEN/);
    expect(problems.join("\n")).toMatch(/SONAR_PROJECT_KEY/);
    expect(problems.join("\n")).toMatch(/GITHUB_REPO/);
  });

  it("rejects an echo or malformed model in live mode", () => {
    expect(validateLiveConfig(live({ model: "echo" })).join("\n")).toMatch(/OMEGA_MODEL/);
    expect(validateLiveConfig(live({ model: "gpt-without-vendor" })).join("\n")).toMatch(/vendor:model/);
  });

  it("rejects an unknown SONAR_REGION instead of guessing a host", () => {
    const problems = validateLiveConfig(live({ sonar: { hostUrl: "https://sonarqube.us", region: "mars", gateMode: "pullRequest", token: "t", projectKey: "p", organization: "" } }));
    expect(problems.join("\n")).toMatch(/SONAR_REGION must be one of eu, us, au/);
  });
});
