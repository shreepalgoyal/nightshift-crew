import { spawn } from "node:child_process";

export interface TirionResult {
  ok: boolean;
  exitCode: number | null;
  outcome: string;
  finalText: string;
  sessionId: string;
  usage: unknown;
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

export function tirionChildEnv(
  parent: NodeJS.ProcessEnv = process.env,
  extra?: Record<string, string>
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...parent };
  for (const name of WITHHELD_FROM_TIRION) delete env[name];
  return extra ? { ...env, ...extra } : env;
}

function spawnTirion(options: TirionRunOptions): Promise<SpawnOutcome> {
  return new Promise((resolve) => {
    const child = spawn(
      options.bin,
      ["--prompt", options.prompt, "--format", "result-json", "--prompt-permission-mode", "fail-on-ask"],
      {
        cwd: options.cwd,
        env: tirionChildEnv(process.env, options.env),
        stdio: ["ignore", "pipe", "pipe"]
      }
    );
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5_000).unref();
    }, options.timeoutMs);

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

function parseTirionOutput(stdout: string, timedOut: boolean, exitCode: number | null): {
  finalText: string;
  outcome: string;
  sessionId: string;
  usage: unknown;
} {
  let parsed: {
    final_text?: string;
    outcome?: string;
    session_id?: string;
    usage?: unknown;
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
  return {
    finalText: parsed.final_text ?? "",
    outcome: parsed.outcome ?? (timedOut ? "timed_out" : exitCode === 0 ? "completed" : "failed"),
    sessionId: parsed.session_id ?? "",
    usage: parsed.usage ?? null
  };
}

async function runTirionOnce(options: TirionRunOptions, attempt: number): Promise<TirionResult> {
  const startedAt = Date.now();
  const { stdout, stderr, exitCode, timedOut } = await spawnTirion(options);
  const durationMs = Date.now() - startedAt;
  const parsed = parseTirionOutput(stdout, timedOut, exitCode);
  return {
    ok: exitCode === 0 && !timedOut,
    exitCode,
    outcome: parsed.outcome,
    finalText: parsed.finalText,
    sessionId: parsed.sessionId,
    usage: parsed.usage,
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
    `- Do not commit, push, or open a pull request. The Night Shift crew handles git.`,
    `- When you are done, reply with a two-sentence summary of what you changed.`
  ].join("\n");
}
