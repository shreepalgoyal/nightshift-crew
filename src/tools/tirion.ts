import { spawn } from "node:child_process";

export interface TirionRoute {
  requestedProvider: string;
  requestedModel: string;
  servedProvider: string;
  servedModel: string;
}

export interface TirionResult {
  ok: boolean;
  exitCode: number | null;
  outcome: string;
  finalText: string;
  sessionId: string;
  usage: unknown;
  /** Provider adapter Tirion called (for example openrouter). */
  provider: string;
  configuredModel: string;
  effectiveModel: string;
  /** Unique requested/served provider+model pairs from Tirion's provider_requests evidence. */
  routes: TirionRoute[];
  stderrTail: string;
  durationMs: number;
  timedOut: boolean;
  attempts: number;
}

export interface TirionRunOptions {
  bin: string;
  prompt: string;
  cwd: string;
  timeoutMs: number;
  /** Extra env for the child. When omitted the child gets the filtered parent env. */
  env?: Record<string, string>;
  /** Extra attempts for exit code 75 (provider connection lost). Default: 0. */
  retries?: number;
  /** Delay between a retryable failure and the next attempt. Default: 3000 ms. */
  retryDelayMs?: number;
  /** Called after each failed attempt that will be retried. */
  onRetry?: (attempt: number, result: TirionResult) => void;
}

interface SpawnOutcome {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
}

/**
 * Secrets the coding agent never needs. Tirion gets the model provider keys it needs to think,
 * but not the SonarQube token, GitHub token or chat webhooks owned by the crew around it.
 */
const WITHHELD_FROM_TIRION = [
  "SONAR_TOKEN",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "SLACK_WEBHOOK_URL",
  "DISCORD_WEBHOOK_URL"
];

/** Exit code Tirion uses for "provider connection lost — safe to re-run". */
export const TIRION_TRANSIENT_EXIT = 75;

/**
 * npm settings for the child. This repo may not ship Prettier or other tools, and an `npx`
 * download turned one live fix into a 15-minute formatting detour. Offline mode makes any such
 * download fail fast instead of pulling an unpinned version from the network.
 */
const TIRION_CHILD_DEFAULTS: Record<string, string> = {
  npm_config_offline: "true",
  npm_config_yes: "false",
  npm_config_audit: "false",
  npm_config_fund: "false"
};

export function tirionChildEnv(
  parent: NodeJS.ProcessEnv = process.env,
  extra?: Record<string, string>
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...parent };
  for (const name of WITHHELD_FROM_TIRION) delete env[name];
  return extra ? { ...env, ...extra } : env;
}

const SANDBOX_PREFLIGHT_TIMEOUT_MS = 15_000;
const SANDBOX_DOCTOR_ARGS = ["doctor", "--json", "--only", "sandbox", "--no-repo-profile", "--no-update-check"];

function spawnTirion(options: TirionRunOptions, args: string[], timeoutMs: number): Promise<SpawnOutcome> {
  return new Promise((resolve) => {
    const child = spawn(options.bin, args, {
      cwd: options.cwd,
      env: tirionChildEnv(process.env, { ...TIRION_CHILD_DEFAULTS, ...options.env }),
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5_000).unref();
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ stdout, stderr: `${stderr}\n${error.message}`, exitCode: null, timedOut });
    });
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode, timedOut });
    });
  });
}

function textField(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Tirion has printed `outcome` both as a plain string and as `{ "status": "failed" }`.
 * Keep the stored value readable so reports never say "exited 1 ([object Object])".
 */
export function outcomeField(value: unknown, fallback: string): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const status = textField(record.status) || textField(record.kind);
    if (status) return status;
    return JSON.stringify(value).slice(0, 120);
  }
  return fallback;
}

/** Pull unique provider/model routes out of Tirion's result-json usage evidence. */
export function extractTirionRoutes(usage: unknown): TirionRoute[] {
  if (!usage || typeof usage !== "object") return [];
  const record = usage as Record<string, unknown>;
  const section =
    (record.session && typeof record.session === "object" ? (record.session as Record<string, unknown>) : undefined) ??
    (record.turn && typeof record.turn === "object" ? (record.turn as Record<string, unknown>) : undefined);
  const requests = Array.isArray(section?.provider_requests) ? section.provider_requests : [];
  const seen = new Set<string>();
  const routes: TirionRoute[] = [];
  for (const raw of requests) {
    if (!raw || typeof raw !== "object") continue;
    const request = raw as Record<string, unknown>;
    const route: TirionRoute = {
      requestedProvider: textField(request.requested_provider),
      requestedModel: textField(request.requested_model),
      servedProvider: textField(request.served_provider),
      servedModel: textField(request.served_model)
    };
    if (!route.requestedProvider && !route.servedProvider && !route.requestedModel && !route.servedModel) continue;
    const key = JSON.stringify(route);
    if (seen.has(key)) continue;
    seen.add(key);
    routes.push(route);
  }
  return routes;
}

function parseTirionOutput(stdout: string, timedOut: boolean, exitCode: number | null): {
  finalText: string;
  outcome: string;
  sessionId: string;
  usage: unknown;
  provider: string;
  configuredModel: string;
  effectiveModel: string;
  routes: TirionRoute[];
} {
  let parsed: {
    final_text?: string;
    outcome?: unknown;
    session_id?: string;
    usage?: unknown;
    provider?: unknown;
    configured_model?: unknown;
    effective_model?: unknown;
  } = {};
  const trimmed = stdout.trim();
  if (trimmed) {
    try {
      parsed = JSON.parse(trimmed) as typeof parsed;
    } catch {
      // Older builds may print plain text even when JSON was requested.
      parsed = { final_text: trimmed };
    }
  }
  const usage = parsed.usage ?? null;
  const routes = extractTirionRoutes(usage);
  const provider = textField(parsed.provider) || routes.find((route) => route.requestedProvider)?.requestedProvider || "";
  const configuredModel = textField(parsed.configured_model) || routes.find((route) => route.requestedModel)?.requestedModel || "";
  const effectiveModel =
    textField(parsed.effective_model) ||
    routes.find((route) => route.servedModel)?.servedModel ||
    configuredModel;
  return {
    finalText: parsed.final_text ?? "",
    outcome: outcomeField(parsed.outcome, timedOut ? "timed_out" : exitCode === 0 ? "completed" : "failed"),
    sessionId: parsed.session_id ?? "",
    usage,
    provider,
    configuredModel,
    effectiveModel,
    routes
  };
}

/** Returns null when the sandbox is available in required mode; otherwise a clear failure reason. */
function sandboxPreflightReason(stdout: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    const output = stdout.trim().slice(0, 200);
    return `doctor returned invalid JSON: ${output || "(empty output)"}`;
  }
  if (!parsed || typeof parsed !== "object") return "doctor returned an unexpected JSON report";
  const root = parsed as Record<string, unknown>;
  const data = root.data && typeof root.data === "object" ? (root.data as Record<string, unknown>) : root;
  const rawChecks = Array.isArray(data.checks) ? data.checks : Array.isArray(root.checks) ? root.checks : [];
  const sandbox = rawChecks.find(
    (entry) => entry && typeof entry === "object" && (entry as Record<string, unknown>).name === "sandbox"
  ) as Record<string, unknown> | undefined;
  if (!sandbox) return "doctor report has no sandbox check";
  const status = textField(sandbox.status);
  const detail = textField(sandbox.detail);
  if (status !== "ok") {
    return `doctor sandbox check status is ${status || "missing"}${detail ? `: ${detail}` : ""}`;
  }
  if (sandbox.required_mode_supported !== true) {
    return "doctor reports required shell sandbox mode is not supported";
  }
  return null;
}

/** Run the bounded doctor preflight before any prompt session; returns a failed result when unavailable. */
async function preflightSandbox(options: TirionRunOptions): Promise<TirionResult | null> {
  const startedAt = Date.now();
  const timeoutMs = Math.min(Math.max(1, options.timeoutMs), SANDBOX_PREFLIGHT_TIMEOUT_MS);
  const doctor = await spawnTirion(options, SANDBOX_DOCTOR_ARGS, timeoutMs);
  const durationMs = Date.now() - startedAt;
  const failed = (reason: string): TirionResult => {
    const message = `sandbox preflight failed: ${reason}`;
    return {
      ok: false,
      exitCode: null,
      outcome: "sandbox-unavailable",
      finalText: message,
      sessionId: "",
      usage: null,
      provider: "",
      configuredModel: "",
      effectiveModel: "",
      routes: [],
      stderrTail: `${message}${doctor.stderr.trim() ? `\n${doctor.stderr.trim()}` : ""}`.slice(-2_000),
      durationMs,
      timedOut: doctor.timedOut,
      attempts: 1
    };
  };
  if (doctor.timedOut) return failed(`doctor timed out after ${timeoutMs}ms`);
  if (doctor.exitCode === null) return failed(doctor.stderr.trim() || "doctor could not be spawned");
  if (doctor.exitCode !== 0) {
    const detail = doctor.stderr.trim() || `doctor exited with code ${doctor.exitCode}`;
    return failed(`doctor exited ${doctor.exitCode}: ${detail}`);
  }
  const reason = sandboxPreflightReason(doctor.stdout);
  return reason ? failed(reason) : null;
}

async function runTirionOnce(options: TirionRunOptions, attempt: number): Promise<TirionResult> {
  const startedAt = Date.now();
  const { stdout, stderr, exitCode, timedOut } = await spawnTirion(
    options,
    [
      "--prompt",
      options.prompt,
      "--format",
      "result-json",
      "--prompt-permission-mode",
      "fail-on-ask",
      "--access",
      "workspace",
      "--shell-sandbox",
      "required"
    ],
    options.timeoutMs
  );
  const durationMs = Date.now() - startedAt;
  const parsed = parseTirionOutput(stdout, timedOut, exitCode);
  return {
    ok: exitCode === 0 && !timedOut,
    exitCode,
    outcome: parsed.outcome,
    finalText: parsed.finalText,
    sessionId: parsed.sessionId,
    usage: parsed.usage,
    provider: parsed.provider,
    configuredModel: parsed.configuredModel,
    effectiveModel: parsed.effectiveModel,
    routes: parsed.routes,
    stderrTail: stderr.slice(-2_000),
    durationMs,
    timedOut,
    attempts: attempt
  };
}

/**
 * Run one headless Tirion task. Tirion's stdout is the answer alone; with --format result-json
 * it is a single JSON object carrying final_text, outcome, session_id and usage.
 */
export async function runTirion(options: TirionRunOptions): Promise<TirionResult> {
  const sandboxFailure = await preflightSandbox(options);
  if (sandboxFailure) return sandboxFailure;
  const retries = Math.max(0, options.retries ?? 0);
  let result = await runTirionOnce(options, 1);
  for (let attempt = 2; !result.ok && result.exitCode === TIRION_TRANSIENT_EXIT && attempt <= retries + 1; attempt += 1) {
    options.onRetry?.(attempt - 1, result);
    await new Promise((resolve) => setTimeout(resolve, options.retryDelayMs ?? 3_000));
    result = await runTirionOnce(options, attempt);
  }
  return result;
}

/** Build the prompt for the characterization-tests commit that precedes a refactor fix. */
export function buildCharacterizePrompt(issue: {
  key: string;
  rule: string;
  message: string;
  file: string;
  line: number;
}): string {
  const location = issue.line ? `${issue.file}:${issue.line}` : issue.file;
  return [
    `Before fixing this SonarQube issue, add characterization tests that lock in the current behavior of the affected code.`,
    ``,
    `Issue: ${issue.key}`,
    `Rule: ${issue.rule}`,
    `Location: ${location}`,
    `Problem: ${issue.message}`,
    ``,
    `Requirements:`,
    `- Only modify test files (for example test/**, tests/**, **/*.test.*, **/*.spec.*). Do not modify production source or configuration.`,
    `- Use the repository's existing test framework and conventions; do not add dependencies.`,
    `- Tests must pass on the current, unchanged code.`,
    `- Cover the target function and its branches so the upcoming refactor is exercised by tests.`,
    `- Never modify .github/**, lockfiles, package.json, or sonar-project.properties; the crew refuses any change that touches them.`,
    `- Do not run formatters, linters, or npx, and do not install packages. This repository may not ship those tools and downloading one is out of scope.`,
    `- Do not create or delete temporary files outside the repository, and do not run commands that need network access.`,
    `- Do not commit, push, or open a pull request. The Night Shift crew handles git.`,
    `- Reply with a two-sentence summary of the tests you added.`
  ].join("\n");
}

/** Build the prompt handed to Tirion for one SonarQube issue. */
export function buildFixPrompt(issue: {
  key: string;
  rule: string;
  message: string;
  file: string;
  line: number;
}): string {
  const location = issue.line ? `${issue.file}:${issue.line}` : issue.file;
  return [
    `Fix one SonarQube issue in this repository.`,
    ``,
    `Issue: ${issue.key}`,
    `Rule: ${issue.rule}`,
    `Location: ${location}`,
    `Problem: ${issue.message}`,
    ``,
    `Requirements:`,
    `- Make the smallest change that resolves the issue.`,
    `- Do not refactor unrelated code, do not reformat whole files, and do not add dependencies.`,
    `- Never modify .github/**, lockfiles, package.json, or sonar-project.properties; the crew refuses any fix that touches them.`,
    `- Keep the existing tests passing; tests added before the fix must keep passing, so preserve their expected behavior.`,
    `- Do not run formatters, linters, or npx, and do not install packages. This repository may not ship those tools and downloading one is out of scope.`,
    `- Do not create or delete temporary files outside the repository, and do not run commands that need network access.`,
    `- Do not commit, push, or open a pull request. The Night Shift crew handles git.`,
    `- When you are done, reply with a two-sentence summary of what you changed.`
  ].join("\n");
}
