#!/usr/bin/env node
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { argv, exit } from "node:process";
import { loadConfig, validateLiveConfig, type Config } from "./config.js";
import { writeDashboard } from "./dashboard.js";
import { createRunLogger, nightDate } from "./logger.js";
import { planNight, runNight, type NightOutcome } from "./night.js";
import { writeReport } from "./report.js";
import { runShift } from "./shift.js";
import { loadAllResults, planPath, readJson, type NightPlan } from "./state.js";
import { tick } from "./tick.js";
import { runCommand } from "./tools/gitops.js";

export interface CliIo {
  out: (text: string) => void;
  err: (text: string) => void;
}

const consoleIo: CliIo = {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text)
};

export interface CliArgs {
  command: string;
  date?: string;
  mock: boolean;
  root?: string;
  runs?: string;
  out?: string;
  json: boolean;
  hours?: number;
  pollMs?: number;
  durationMs?: number;
}

const VALUE_FLAGS: Record<string, keyof CliArgs> = {
  "--date": "date",
  "--root": "root",
  "--runs": "runs",
  "--out": "out",
  "--hours": "hours",
  "--poll-ms": "pollMs",
  "--duration-ms": "durationMs"
};

const NUMBER_FLAGS = new Set<keyof CliArgs>(["hours", "pollMs", "durationMs"]);

export function parseArgs(raw: string[]): CliArgs {
  if (raw[0] === "--help" || raw[0] === "-h") return { command: "help", mock: false, json: false };
  const args: CliArgs = { command: raw[0] ?? "help", mock: false, json: false };
  for (let i = 1; i < raw.length; i += 1) {
    const arg = raw[i]!;
    if (arg === "--mock") args.mock = true;
    else if (arg === "--json") args.json = true;
    else if (arg === "--help" || arg === "-h") return { command: "help", mock: false, json: false };
    else if (arg in VALUE_FLAGS) {
      const key = VALUE_FLAGS[arg]!;
      const value = raw[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      if (NUMBER_FLAGS.has(key)) {
        const parsed = Number(value);
        if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`${arg} must be a non-negative number (got '${value}')`);
        args[key] = parsed as never;
      } else {
        args[key] = value as never;
      }
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function resolveDate(args: Pick<CliArgs, "date">): string {
  if (args.date && !ISO_DATE.test(args.date)) {
    throw new Error(`--date must be YYYY-MM-DD (got '${args.date}')`);
  }
  return args.date ?? nightDate();
}

function buildConfig(args: CliArgs): Config {
  const overrides: Partial<Config> = {};
  if (args.root) overrides.repoRoot = resolve(args.root);
  if (args.mock) {
    // --mock always runs offline, even when a live model is configured in .env.
    overrides.mock = true;
    overrides.model = "echo";
    overrides.reviewerModel = "echo";
  }
  return loadConfig(overrides);
}

export function usage(): string {
  return [
    "Night Shift Crew — overnight SonarQube tech-debt crew (Omega + Tirion)",
    "",
    "Usage:",
    "  tsx src/cli.ts plan    [--date YYYY-MM-DD] [--mock] [--json]",
    "  tsx src/cli.ts run     [--date YYYY-MM-DD] [--mock] [--json]",
    "  tsx src/cli.ts resume  [--date YYYY-MM-DD] [--mock] [--json]",
    "  tsx src/cli.ts tick    [--date YYYY-MM-DD] [--mock] [--json]     run tonight's shift if due",
    "  tsx src/cli.ts shift   [--date YYYY-MM-DD] [--hours 6] [--poll-ms 60000] [--mock] [--json]",
    "  tsx src/cli.ts report  [--date YYYY-MM-DD] [--json]",
    "  tsx src/cli.ts status  [--date YYYY-MM-DD] [--json]",
    "  tsx src/cli.ts doctor  [--json]                  check setup without spending tokens",
    "  tsx src/cli.ts demo    [--root DIR] [--mock] [--json]   offline mock run (default ./.demo)",
    "  tsx src/cli.ts dashboard [--runs DIR] [--out FILE] [--date YYYY-MM-DD] [--json]   static night dashboard",
    "",
    "Environment (see .env.example): OMEGA_MODEL, NIGHTSHIFT_REVIEWER_MODEL, SONAR_TOKEN,",
    "SONAR_PROJECT_KEY, SONAR_ORGANIZATION, GITHUB_REPO, TIRION_BIN, NIGHTSHIFT_* overrides.",
    ""
  ].join("\n");
}

async function cmdPlan(config: Config, date: string, json: boolean, io: CliIo): Promise<void> {
  const logger = createRunLogger(config.runsDir, date);
  const plan = await planNight(config, logger, date);
  if (json) {
    io.out(`${JSON.stringify({ path: planPath(config, date), plan }, null, 2)}\n`);
  } else {
    io.out(`Planned ${plan.issues.length} of ${plan.scanned} scanned SonarQube issues for ${date}\n`);
    for (const issue of plan.issues) {
      io.out(`- ${issue.key} · ${issue.rule} · ${issue.file}${issue.line ? `:${issue.line}` : ""}\n`);
    }
  }
}

function reportRunOutcome(outcome: NightOutcome, label: string, json: boolean, io: CliIo): void {
  if (json) {
    io.out(`${JSON.stringify(outcome, null, 2)}\n`);
  } else {
    io.out(`${label} ${outcome.date}: ${outcome.results.length} processed, ${outcome.report.fixed} fixed, ${outcome.report.needsAttention} need attention\n`);
    io.out(`Report: ${outcome.report.path}\n`);
  }
}

async function cmdRun(config: Config, date: string, json: boolean, label: string, io: CliIo): Promise<void> {
  reportRunOutcome(await runNight(config, date), label, json, io);
}

async function cmdReport(config: Config, date: string, json: boolean, io: CliIo): Promise<void> {
  const plan = readJson<NightPlan>(planPath(config, date));
  if (!plan) throw new Error(`No plan for ${date} at ${planPath(config, date)}. Run 'plan' first.`);
  const logger = createRunLogger(config.runsDir, date);
  const report = await writeReport(config, logger, plan, loadAllResults(config, date));
  if (json) {
    io.out(`${JSON.stringify({ path: report.path, fixed: report.fixed, needsAttention: report.needsAttention }, null, 2)}\n`);
  } else {
    io.out(report.text);
  }
}

async function cmdStatus(config: Config, date: string, json: boolean, io: CliIo): Promise<void> {
  const plan = readJson<NightPlan>(planPath(config, date));
  const results = loadAllResults(config, date);
  const outcomes: Record<string, number> = {};
  for (const result of results) outcomes[result.outcome] = (outcomes[result.outcome] ?? 0) + 1;
  const summary = {
    date,
    mode: config.mock ? "mock" : "live",
    model: config.model,
    planned: plan?.issues.length ?? 0,
    processed: results.length,
    fixed: results.filter((result) => result.outcome === "fixed").length,
    outcomes,
    runsDir: config.runsDir,
    stateDir: config.stateDir
  };
  if (json) {
    io.out(`${JSON.stringify(summary, null, 2)}\n`);
    return;
  }
  io.out(`Night Shift ${date} (${summary.mode}, model ${summary.model || "(unset)"})\n`);
  io.out(`planned=${summary.planned} processed=${summary.processed} fixed=${summary.fixed}\n`);
  for (const result of results) {
    io.out(`- ${result.issueKey}: ${result.outcome}${result.prUrl ? ` ${result.prUrl}` : ""}\n`);
  }
}

async function cmdDashboard(config: Config, args: CliArgs, io: CliIo): Promise<void> {
  const runsDir = resolve(args.runs ?? join(config.repoRoot, "runs"));
  const outPath = resolve(args.out ?? join(config.repoRoot, "docs", "index.html"));
  const { model } = writeDashboard(runsDir, outPath, {
    defaultDate: args.date ? resolveDate({ date: args.date }) : undefined
  });
  if (args.json) {
    io.out(
      `${JSON.stringify(
        {
          path: outPath,
          defaultDate: model.defaultDate,
          nights: model.nights.map((night) => ({
            date: night.date,
            attempted: night.summary.attempted,
            prsOpened: night.summary.prsOpened,
            ready: night.summary.ready,
            needsAttention: night.summary.needsAttention
          }))
        },
        null,
        2
      )}\n`
    );
  } else {
    io.out(`Dashboard written to ${outPath} (${model.nights.length} night(s), default ${model.defaultDate})\n`);
  }
}

async function cmdDemo(args: CliArgs, io: CliIo): Promise<void> {
  const demoRoot = resolve(args.root ?? ".demo");
  const config = loadConfig({
    repoRoot: demoRoot,
    mock: true,
    model: "echo",
    stepDelayMs: Number(process.env.NIGHTSHIFT_DEMO_STEP_MS ?? 400),
    // The offline demo always processes the full mock plan with no pacing delays, even if .env sets them.
    issuesPerRun: 0,
    issueSpacingMs: 0
  });
  const date = resolveDate(args);
  const outcome = await runNight(config, date);
  if (args.json) {
    io.out(`${JSON.stringify({ date, reportPath: outcome.report.path, results: outcome.results }, null, 2)}\n`);
  } else {
    io.out(outcome.report.text);
    io.out(`\n(Mock demo written under ${demoRoot}; no git, GitHub, SonarQube or model calls were made.)\n`);
  }
}

const KEY_FOR_VENDOR: Record<string, string[]> = {
  openai: ["OPENAI_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
  google: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  gemini: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  groq: ["GROQ_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  xai: ["XAI_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
  together: ["TOGETHER_API_KEY"]
};

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

/** Read-only setup check. Never calls a model and never prints secret values. */
export async function runDoctor(config: Config): Promise<{ ok: boolean; checks: DoctorCheck[] }> {
  const checks: DoctorCheck[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });

  const problems = validateLiveConfig(config);
  add("config", problems.length === 0, problems.length === 0 ? `mode=${config.mock ? "mock" : "live"}, model=${config.model || "(unset)"}` : problems.join(" "));
  add("env file", existsSync(resolve(config.repoRoot, ".env")), existsSync(resolve(config.repoRoot, ".env")) ? ".env present" : "no .env (shell environment only)");

  const vendor = config.model.includes(":") ? config.model.slice(0, config.model.indexOf(":")) : "";
  if (config.mock || config.model === "echo") {
    add("model key", true, "mock mode needs no key");
  } else if (vendor.toLowerCase() === "ollama" || vendor.toLowerCase() === "lmstudio") {
    add("model key", true, `${vendor} is a local server`);
  } else {
    const names = KEY_FOR_VENDOR[vendor.toLowerCase()] ?? [`${vendor.toUpperCase()}_API_KEY`];
    const present = names.filter((name) => Boolean(process.env[name]?.trim()));
    add("model key", present.length > 0, present.length > 0 ? `${present.join(", ")} is set` : `none of ${names.join(", ")} is set`);
  }

  const gitOk = await runCommand("git", ["rev-parse", "--is-inside-work-tree"], { cwd: config.repoRoot, timeoutMs: 10_000 });
  add("git repo", gitOk.code === 0 && gitOk.stdout.trim() === "true", gitOk.code === 0 ? "working tree found" : "not a git repository");
  if (gitOk.code === 0) {
    const remote = await runCommand("git", ["remote", "get-url", "origin"], { cwd: config.repoRoot, timeoutMs: 10_000 });
    add("git remote", remote.code === 0 && Boolean(remote.stdout.trim()), remote.code === 0 ? remote.stdout.trim() : "no origin remote");
    const dirty = await runCommand("git", ["status", "--porcelain"], { cwd: config.repoRoot, timeoutMs: 10_000 });
    add("git clean", dirty.code === 0 && !dirty.stdout.trim(), dirty.stdout.trim() ? `${dirty.stdout.trim().split("\n").length} uncommitted path(s)` : "working tree clean");
  }

  const tirion = await runCommand(config.tirionBin, ["--version"], { cwd: config.repoRoot, timeoutMs: 15_000 });
  add("tirion", tirion.code === 0, tirion.code === 0 ? tirion.stdout.trim().split("\n")[0]! : `'${config.tirionBin}' not runnable`);
  const omega = await runCommand("omega", ["--version"], { cwd: config.repoRoot, timeoutMs: 15_000 });
  add("omega cli", omega.code === 0, omega.code === 0 ? omega.stdout.trim().split("\n")[0]! : "optional: omega CLI not on PATH");
  const gh = await runCommand("gh", ["auth", "status"], { cwd: config.repoRoot, timeoutMs: 15_000 });
  add("gh auth", gh.code === 0, gh.code === 0 ? "logged in" : "gh is not authenticated");

  return { ok: checks.every((check) => check.ok || check.name === "env file" || check.name === "omega cli"), checks };
}

async function cmdDoctor(config: Config, json: boolean, io: CliIo): Promise<number> {
  const result = await runDoctor(config);
  if (json) {
    io.out(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    io.out(`Night Shift doctor — ${result.ok ? "ready" : "not ready"}\n`);
    for (const check of result.checks) {
      io.out(`${check.ok ? "ok  " : "FAIL"}  ${check.name.padEnd(11)} ${check.detail}\n`);
    }
  }
  return result.ok ? 0 : 1;
}

async function cmdShift(config: Config, args: CliArgs, io: CliIo): Promise<void> {
  const hours = args.hours ?? (args.durationMs !== undefined ? undefined : 6);
  const summary = await runShift(config, {
    date: args.date ? resolveDate({ date: args.date }) : undefined,
    hours,
    durationMs: args.durationMs,
    pollMs: args.pollMs,
    handleSignals: true
  });
  if (args.json) {
    io.out(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    io.out(
      `Shift ${summary.reason === "signal" ? `stopped by ${summary.signal}` : "complete"} after ${(summary.durationMs / 3_600_000).toFixed(2)}h: ` +
        `${summary.ticks} ticks (${summary.ran} ran, ${summary.idle} idle, ${summary.errors} errors)\n`
    );
  }
}

export async function runCli(rawArgs: string[], io: CliIo = consoleIo): Promise<number> {
  let args: CliArgs;
  try {
    args = parseArgs(rawArgs);
  } catch (error) {
    io.err(`nightshift: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  if (args.command === "help") {
    io.out(usage());
    return 0;
  }

  try {
    if (args.command === "demo") {
      await cmdDemo(args, io);
      return 0;
    }

    const config = buildConfig(args);

    switch (args.command) {
      case "plan": {
        const date = resolveDate(args);
        await cmdPlan(config, date, args.json, io);
        return 0;
      }
      case "run": {
        const date = resolveDate(args);
        await cmdRun(config, date, args.json, "Ran", io);
        return 0;
      }
      case "resume": {
        const date = resolveDate(args);
        await cmdRun(config, date, args.json, "Resumed", io);
        return 0;
      }
      case "tick": {
        const result = await tick(config, args.date);
        if (args.json) io.out(`${JSON.stringify(result, null, 2)}\n`);
        else io.out(result.message ? `${result.message}\n` : `tick: ${result.status}\n`);
        return result.status === "error" ? 1 : 0;
      }
      case "report": {
        const date = resolveDate(args);
        await cmdReport(config, date, args.json, io);
        return 0;
      }
      case "status": {
        const date = resolveDate(args);
        await cmdStatus(config, date, args.json, io);
        return 0;
      }
      case "shift": {
        await cmdShift(config, args, io);
        return 0;
      }
      case "doctor":
        return cmdDoctor(config, args.json, io);
      case "dashboard": {
        await cmdDashboard(config, args, io);
        return 0;
      }
      default:
        io.err(`nightshift: unknown command '${args.command}'\n\n${usage()}`);
        return 1;
    }
  } catch (error) {
    io.err(`nightshift: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

const isDirectRun = process.argv[1] ? import.meta.url === pathToFileURL(process.argv[1]).href : false;
if (isDirectRun) {
  void runCli(argv.slice(2))
    .then((code) => exit(code))
    .catch((error) => {
      process.stderr.write(`nightshift: ${error instanceof Error ? error.message : String(error)}\n`);
      exit(1);
    });
}
