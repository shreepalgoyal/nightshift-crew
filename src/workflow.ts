import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agent,
  agentStep,
  createProviderFromModel,
  defineWorkflow,
  echoModel,
  inputStep,
  outputStep,
  tool,
  toolStep,
  type AgentSpec,
  type AgentWorkflowCheckpoint,
  type AgentWorkflowStreamEvent,
  type JsonValue,
  type ModelProvider,
  type ModelResponse,
  type ModelStreamEvent,
  type OmegaWorkflow,
  type ToolDefinition
} from "@future-agi/omega-core";
import type { Config } from "./config.js";
import type { RunLogger } from "./logger.js";
import {
  loadAllResults,
  loadIssueResult,
  readJson,
  saveIssueResult,
  writeJsonAtomic,
  checkpointPath,
  type IssueOutcome,
  type IssueResult
} from "./state.js";
import type { GateTarget, NightIssue } from "./tools/sonar.js";
import { buildCharacterizePrompt, buildFixPrompt, runTirion } from "./tools/tirion.js";
import {
  commitAndPush,
  commitCharacterization,
  DeniedFixPathError,
  existingCharacterization,
  guardFixPaths,
  PathCheckError,
  isTestFixPath,
  markPullRequestReady,
  openPullRequest,
  pendingFixPaths,
  prepareBranch,
  resetWorktree,
  returnToBase,
  runCommand,
  runTests
} from "./tools/gitops.js";
import { PREFERRED_RULE_IDS, ruleId } from "./rules.js";
import { countRuleIssues, waitForGate } from "./tools/sonar.js";
import { evaluateCoverageGuard } from "./tools/coverage.js";

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Split a `vendor:model` string into provider and model id. */
function splitModelRoute(model: string): { provider: string; model: string } {
  const index = model.indexOf(":");
  if (index > 0) return { provider: model.slice(0, index), model: model.slice(index + 1) };
  return { provider: "", model };
}

/** Tirion's configured provider/model, from its env or the crew's model setting. */
function tirionConfiguredRoute(config: Config): { provider: string; model: string } {
  const envProvider = process.env.TIRION_BUILD_PROVIDER_PROFILE?.trim() ?? "";
  const envModel = process.env.TIRION_BUILD_BASE_MODEL?.trim() ?? "";
  const fallback = splitModelRoute(config.model);
  return {
    provider: envProvider || fallback.provider,
    model: envModel || fallback.model
  };
}

/** Provider/model evidence to put on every Tirion log line. */
function tirionRouteFields(
  configured: { provider: string; model: string },
  result: {
    provider: string;
    configuredModel: string;
    effectiveModel: string;
    routes: Array<{
      requestedProvider: string;
      requestedModel: string;
      servedProvider: string;
      servedModel: string;
    }>;
  }
) {
  return {
    provider: result.provider || configured.provider,
    model: result.effectiveModel || result.configuredModel || configured.model,
    configuredModel: result.configuredModel || configured.model,
    servedRoutes: result.routes
  };
}

export interface IssueWorkflowDeps {
  config: Config;
  logger: RunLogger;
  date: string;
}

export interface SavedCheckpoint {
  savedAt: string;
  workflowRunId: string;
  checkpoint: AgentWorkflowCheckpoint;
}

/** The input handed to the per-issue workflow. Mirrors the issue fields the steps read. */
export function issueInput(issue: NightIssue): JsonObject {
  return {
    key: issue.key,
    rule: issue.rule,
    message: issue.message,
    file: issue.file,
    line: issue.line,
    severity: issue.severity,
    type: issue.type
  };
}

interface JsonObject {
  [key: string]: JsonValue;
}

export function buildReviewer(config: Config) {
  return agent({
    id: "reviewer",
    name: "Night Shift Reviewer",
    instructions: [
      "You are the Night Shift Reviewer for one autonomous code fix.",
      "You receive a SonarQube issue and the git diff that claims to fix it.",
      "Reply with exactly one line. Start with APPROVE when the diff is a small, relevant change that resolves the issue.",
      "Start with REJECT: <reason> when the diff is empty, touches secrets or credentials, deletes tests, changes unrelated behaviour, touches .github/, lockfiles, package.json or sonar-project.properties, or does not address the issue.",
      "Never use tools. Keep the reply under 30 words."
    ].join(" "),
    model: config.reviewerModel || config.model,
    tools: []
  });
}

/** Maximum characters of diff handed to the Reviewer; enough for a normal refactor plus tests. */
export const REVIEW_DIFF_BUDGET = 32_000;

export interface ComposedReviewDiff {
  text: string;
  files: string[];
  pendingChars: number;
  committedChars: number;
  truncated: boolean;
}

function diffFileNames(diff: string): string[] {
  const names: string[] = [];
  for (const match of diff.matchAll(/^diff --git a\/\S+ b\/(\S+)$/gm)) names.push(match[1]!);
  return names;
}

function truncateDiff(body: string, room: number): string {
  if (room <= 0) return "… [diff omitted to keep the review input bounded]";
  return `${body.slice(0, room)}\n… [diff truncated: ${body.length - room} characters omitted]`;
}

/**
 * Build the diff text the Reviewer reads. The pending fix comes first and gets the budget before
 * the committed characterization tests, so a large test file can never push the actual fix out
 * of view (this is what made the Reviewer reject a correct refactor in the first live night).
 */
export function composeReviewDiff(input: { pending: string; committed: string; budget?: number }): ComposedReviewDiff {
  const budget = Math.max(200, input.budget ?? REVIEW_DIFF_BUDGET);
  const pending = input.pending.trim();
  const committed = input.committed.trim();
  const files = [...new Set([...diffFileNames(pending), ...diffFileNames(committed)])];
  const truncated = pending.length + committed.length > budget;

  const pendingRoom = Math.min(pending.length, budget);
  const pendingBody = pending.length > pendingRoom ? truncateDiff(pending, pendingRoom) : pending;
  const committedRoom = Math.max(0, budget - pendingBody.length);
  const committedBody =
    committed.length > committedRoom ? truncateDiff(committed, committedRoom) : committed;

  const sections: string[] = [`Files changed (fix + tests): ${files.length > 0 ? files.join(", ") : "(none detected)"}`];
  sections.push(`Pending fix diff:\n${pendingBody || "(no pending diff)"}`);
  if (committed) sections.push(`Committed characterization tests (first commit):\n${committedBody}`);
  return {
    text: sections.join("\n\n"),
    files,
    pendingChars: pending.length,
    committedChars: committed.length,
    truncated
  };
}

export interface ParsedReview {
  verdict: "approve" | "reject";
  text: string;
}

/**
 * Fail closed: only a reply that clearly says APPROVE is an approval. Anything empty, malformed
 * or starting with REJECT is a rejection. Tolerates markdown decoration around the verdict word.
 */
export function parseReview(raw: string): ParsedReview {
  const cleaned = String(raw ?? "").replace(/[*`>#]/g, " ").replace(/\s+/g, " ").trim();
  // The verdict has to be the first word of the reply. Finding APPROVE somewhere in a sentence
  // like "I cannot APPROVE or REJECT yet" is not an approval, so it fails closed.
  const match = /^(APPROVE|REJECT)\b/i.exec(cleaned.slice(0, 600));
  if (!match || match[1]!.toUpperCase() !== "APPROVE") {
    return { verdict: "reject", text: cleaned.slice(0, 300) };
  }
  return { verdict: "approve", text: cleaned.slice(0, 300) };
}

/**
 * Wrap a model provider so every response logs the configured provider/model and, when Omega's
 * direct OpenRouter route reports it, the upstream provider and model that actually served it.
 * Means and models still pass through untouched.
 */
export function instrumentProvider(
  provider: ModelProvider,
  config: Config,
  logger: RunLogger,
  issueKey: string
): ModelProvider {
  const route = splitModelRoute(config.reviewerModel || config.model);
  const logResponse = (response: ModelResponse): void => {
    const metadata = (response.metadata ?? {}) as Record<string, unknown>;
    const servedProvider = typeof metadata.servedProvider === "string" && metadata.servedProvider ? metadata.servedProvider : null;
    const servedModel = typeof metadata.servedModel === "string" && metadata.servedModel ? metadata.servedModel : route.model;
    logger.event("reviewer.call", {
      issueKey,
      provider: route.provider,
      model: route.model,
      servedProvider,
      servedModel,
      usage: response.usage ?? null
    });
  };
  return new Proxy(provider, {
    get(target, prop) {
      if (prop === "generate") {
        return async (request: Parameters<ModelProvider["generate"]>[0]): Promise<ModelResponse> => {
          const response = await target.generate(request);
          logResponse(response);
          return response;
        };
      }
      if (prop === "stream") {
        const stream = target.stream;
        if (!stream) return undefined;
        return async function* (request: Parameters<NonNullable<ModelProvider["stream"]>>[0]): AsyncIterable<ModelStreamEvent> {
          for await (const event of stream.call(target, request)) {
            if (event.kind === "model.stream.completed" && event.response) logResponse(event.response);
            yield event;
          }
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}

export function createRuntime(
  config: Config,
  tools: readonly ToolDefinition[],
  hooks?: { logger?: RunLogger; issueKey?: string }
): OmegaRuntime {
  const toolRegistry = new ToolRegistry();
  for (const definition of tools) toolRegistry.register(definition);
  const providers = new ProviderRegistry();
  const base = config.model === "echo" ? echoModel() : createProviderFromModel(config.model);
  const provider = hooks?.logger ? instrumentProvider(base, config, hooks.logger, hooks.issueKey ?? "") : base;
  providers.register(provider);
  return new OmegaRuntime({ tools: toolRegistry, providers });
}

/**
 * Checkpoint saver. Runs synchronously inside the runner's awaited event handler, writing to a
 * temp file and renaming it so a SIGKILL mid-write never corrupts the last good checkpoint.
 */
export function checkpointSaver(
  path: string,
  logger: RunLogger,
  issueKey: string,
  reviewerRoute?: { provider: string; model: string }
) {
  return (event: AgentWorkflowStreamEvent): void => {
    if (event.kind === "workflow.step.started" && event.nodeId === "review") {
      logger.event("reviewer.start", {
        issueKey,
        superstep: event.superstep ?? null,
        provider: reviewerRoute?.provider ?? "",
        model: reviewerRoute?.model ?? ""
      });
      return;
    }
    if (event.kind === "workflow.step.finished" && event.nodeId === "review") {
      logger.event("reviewer.done", {
        issueKey,
        superstep: event.superstep ?? null,
        attempt: event.attempt ?? null,
        provider: reviewerRoute?.provider ?? "",
        model: event.model ?? reviewerRoute?.model ?? ""
      });
      return;
    }
    if (event.kind === "workflow.checkpointed" && event.checkpoint) {
      writeJsonAtomic(path, {
        savedAt: new Date().toISOString(),
        workflowRunId: event.workflowRunId,
        checkpoint: event.checkpoint
      } satisfies SavedCheckpoint);
      logger.event("workflow.checkpointed", {
        issueKey,
        superstep: event.checkpoint.superstep,
        phase: event.checkpoint.phase,
        completed: event.checkpoint.completedNodeIds,
        next: event.checkpoint.nextNodeIds
      });
      return;
    }
    if (event.kind === "workflow.step.finished" && event.nodeId) {
      logger.event("workflow.step.finished", {
        issueKey,
        nodeId: event.nodeId,
        superstep: event.superstep ?? null
      });
      return;
    }
    if (event.kind === "workflow.failed") {
      logger.event("workflow.failed", { issueKey, error: event.error ?? "unknown" });
    }
  };
}

/**
 * Build the per-issue workflow: scout branch, Tirion fix, Reviewer agent, commit, verify
 * (tests + SonarQube quality gate), publish (PR only when green), and record the result.
 * Every tool returns a shaped result instead of throwing, so one failed issue is recorded
 * as a failure and never takes the night down.
 */
export function buildIssueWorkflow(deps: IssueWorkflowDeps): {
  workflow: OmegaWorkflow;
  agents: AgentSpec[];
  tools: ToolDefinition[];
} {
  const { config, logger, date } = deps;

  const prepareBranchTool = tool({
    name: "prepare_branch",
    description: "Create or reuse the git branch for one SonarQube issue.",
    inputSchema: { issueKey: "string" },
    execute: async ({ issueKey }: { issueKey: string }) => {
      try {
        const state = await prepareBranch(config, issueKey);
        logger.event("scout.branch", { issueKey, branch: state.branch, created: state.created });
        return { ok: true, branch: state.branch, created: state.created, error: "" };
      } catch (error) {
        return { ok: false, branch: "", created: false, error: String(error) };
      }
    }
  });

  const characterizeTool = tool({
    name: "characterize",
    description:
      "For refactoring rules (cognitive complexity and nested ternaries), ask Tirion to add characterization " +
      "tests that pass on the unchanged code, then commit them as a separate test: commit before the fix.",
    inputSchema: { issueKey: "string", rule: "string", message: "string", file: "string", line: "number" },
    execute: async (input: { issueKey: string; rule: string; message: string; file: string; line: number }) => {
      const id = ruleId(input.rule);
      const base = {
        attempted: false,
        ok: true,
        committed: false,
        files: [] as string[],
        sha: "",
        reason: "",
        finalText: "",
        sessionId: "",
        durationMs: 0
      };
      if (!PREFERRED_RULE_IDS.has(id)) {
        return { ...base, reason: `rule ${id} does not need characterization tests` };
      }
      if (config.mock) {
        await delay(config.stepDelayMs);
        const result = {
          ...base,
          attempted: true,
          committed: true,
          files: ["test/characterization.test.ts"],
          sha: "mock",
          finalText: `mock: characterization tests for ${input.rule}`,
          sessionId: `mock-session-${input.issueKey}`,
          durationMs: config.stepDelayMs
        };
        logger.event("characterization.commit", { issueKey: input.issueKey, files: result.files, sha: result.sha });
        return result;
      }

      // A crash after the test commit but before the checkpoint re-runs this step: reuse that commit.
      await resetWorktree(config);
      const existing = await existingCharacterization(config, input.issueKey);
      if (existing) {
        logger.event("characterization.resume", {
          issueKey: input.issueKey,
          files: existing.files,
          sha: existing.sha
        });
        return {
          ...base,
          attempted: true,
          ok: true,
          committed: true,
          files: existing.files,
          sha: existing.sha,
          reason: "reused existing characterization commit"
        };
      }

      const tirionRoute = tirionConfiguredRoute(config);
      logger.event("tirion.characterize.start", {
        issueKey: input.issueKey,
        file: input.file,
        rule: input.rule,
        provider: tirionRoute.provider,
        model: tirionRoute.model
      });
      const result = await runTirion({
        bin: config.tirionBin,
        prompt: buildCharacterizePrompt({
          key: input.issueKey,
          rule: input.rule,
          message: input.message,
          file: input.file,
          line: input.line
        }),
        cwd: config.repoRoot,
        timeoutMs: config.tirionTimeoutMs,
        retries: config.tirionRetries,
        onRetry: (attempt, failed) =>
          logger.event("tirion.retry", {
            issueKey: input.issueKey,
            phase: "characterize",
            attempt,
            exitCode: failed.exitCode,
            outcome: failed.outcome
          })
      });
      const shaped = {
        attempted: true,
        ok: false,
        committed: false,
        files: [] as string[],
        sha: "",
        reason: "",
        finalText: result.finalText.slice(0, 4_000),
        sessionId: result.sessionId,
        durationMs: result.durationMs
      };
      logger.event("tirion.characterize.done", {
        issueKey: input.issueKey,
        ok: result.ok,
        exitCode: result.exitCode,
        outcome: result.outcome,
        durationMs: result.durationMs,
        sessionId: result.sessionId,
        ...tirionRouteFields(tirionRoute, result)
      });
      if (!result.ok) {
        await resetWorktree(config);
        return { ...shaped, reason: `Tirion exited ${result.exitCode ?? -1} (${result.outcome})` };
      }

      const pending = await pendingFixPaths(config);
      const nonTest = pending.filter((path) => !isTestFixPath(path));
      if (nonTest.length > 0) {
        await resetWorktree(config);
        const reason = `characterization touched non-test files: ${nonTest.join(", ")}`;
        logger.event("characterization.rejected", { issueKey: input.issueKey, reason, nonTest });
        return { ...shaped, reason };
      }
      if (pending.length === 0) {
        await resetWorktree(config);
        return { ...shaped, reason: "Tirion added no characterization tests" };
      }

      const tests = await runTests(config);
      if (!tests.ok) {
        await resetWorktree(config);
        const reason = "characterization tests failed on the unchanged code";
        logger.event("characterization.rejected", { issueKey: input.issueKey, reason, output: tests.output.slice(-500) });
        return { ...shaped, reason };
      }

      try {
        const commit = await commitCharacterization(config, input.issueKey, pending);
        await resetWorktree(config);
        if (!commit.committed) {
          return { ...shaped, reason: "Tirion's characterization tests produced no commit" };
        }
        logger.event("characterization.commit", {
          issueKey: input.issueKey,
          files: commit.files,
          sha: commit.sha,
          sessionId: result.sessionId
        });
        return { ...shaped, ok: true, committed: true, files: commit.files, sha: commit.sha };
      } catch (error) {
        await resetWorktree(config);
        const reason = String(error);
        logger.event("characterization.rejected", { issueKey: input.issueKey, reason });
        return { ...shaped, reason };
      }
    }
  });

  const tirionFixTool = tool({
    name: "tirion_fix",
    description:
      "Ask the Tirion coding agent to fix one SonarQube issue in the repository working tree. " +
      "Runs `tirion --prompt ... --format result-json --prompt-permission-mode fail-on-ask`.",
    inputSchema: { issueKey: "string", rule: "string", message: "string", file: "string", line: "number" },
    execute: async (input: { issueKey: string; rule: string; message: string; file: string; line: number }) => {
      const tirionRoute = tirionConfiguredRoute(config);
      logger.event("tirion.fix.start", {
        issueKey: input.issueKey,
        file: input.file,
        rule: input.rule,
        provider: tirionRoute.provider,
        model: tirionRoute.model
      });
      if (config.mock) {
        await delay(config.stepDelayMs);
        const result = {
          ok: true,
          exitCode: 0,
          outcome: "completed",
          finalText: `mock: resolved ${input.rule} in ${input.file}`,
          sessionId: `mock-session-${input.issueKey}`,
          durationMs: config.stepDelayMs
        };
        logger.event("tirion.fix.done", { issueKey: input.issueKey, ...result });
        return result;
      }
      const result = await runTirion({
        bin: config.tirionBin,
        prompt: buildFixPrompt({
          key: input.issueKey,
          rule: input.rule,
          message: input.message,
          file: input.file,
          line: input.line
        }),
        cwd: config.repoRoot,
        timeoutMs: config.tirionTimeoutMs,
        retries: config.tirionRetries,
        onRetry: (attempt, failed) =>
          logger.event("tirion.retry", {
            issueKey: input.issueKey,
            attempt,
            exitCode: failed.exitCode,
            outcome: failed.outcome
          })
      });
      const shaped = {
        ok: result.ok,
        exitCode: result.exitCode ?? -1,
        outcome: result.outcome,
        finalText: result.finalText.slice(0, 4_000),
        sessionId: result.sessionId,
        durationMs: result.durationMs,
        attempts: result.attempts
      };
      logger.event("tirion.fix.done", {
        issueKey: input.issueKey,
        ...shaped,
        ...tirionRouteFields(tirionRoute, result),
        stderrTail: result.stderrTail.slice(-300)
      });
      return shaped;
    }
  });

  const diffTool = tool({
    name: "diff_pending",
    description: "Return the pending working-tree diff for the Reviewer agent to inspect.",
    inputSchema: {},
    execute: async () => {
      if (config.mock) {
        await delay(Math.min(config.stepDelayMs, 150));
        return {
          diff: [
            "diff --git a/test/characterization.test.ts b/test/characterization.test.ts",
            "+ test('pins current behavior', () => { ... });",
            "",
            "diff --git a/src/greet.ts b/src/greet.ts",
            "- const unused = 1;",
            "+ // removed unused variable"
          ].join("\n")
        };
      }
      try {
        const pending = await runCommand("git", ["diff", "--no-color"], {
          cwd: config.repoRoot,
          timeoutMs: 30_000
        });
        const committed = await runCommand(
          "git",
          ["diff", "--no-color", `${config.github.defaultBranch}...HEAD`],
          { cwd: config.repoRoot, timeoutMs: 30_000 }
        );
        const composed = composeReviewDiff({
          pending: pending.stdout,
          committed: committed.stdout
        });
        logger.event("reviewer.diff", {
          files: composed.files,
          pendingChars: composed.pendingChars,
          committedChars: composed.committedChars,
          sentChars: composed.text.length,
          truncated: composed.truncated
        });
        return { diff: composed.text };
      } catch (error) {
        return { diff: `(diff unavailable: ${String(error)})` };
      }
    }
  });

  const commitTool = tool({
    name: "commit_push",
    description: "Stage, commit and push the current branch after the Reviewer approved the diff. Idempotent.",
    inputSchema: { issueKey: "string", branch: "string" },
    execute: async ({ issueKey, branch }: { issueKey: string; branch: string }) => {
      if (!branch) {
        return { committed: false, pushed: false, changedFiles: [] as string[], deniedPaths: [] as string[], pathCheckError: "", error: "no branch" };
      }
      try {
        const state = await commitAndPush(config, branch, issueKey);
        logger.event("git.commit", { issueKey, branch, ...state });
        return { committed: state.committed, pushed: state.pushed, changedFiles: state.changedFiles, deniedPaths: [] as string[], pathCheckError: "", error: "" };
      } catch (error) {
        const deniedPaths = error instanceof DeniedFixPathError ? error.denied : [];
        const pathCheckError = error instanceof PathCheckError ? error.reason : "";
        if (pathCheckError) {
          logger.event("git.path-check-failed", { issueKey, branch, reason: pathCheckError });
        } else if (deniedPaths.length > 0) {
          logger.event("git.path-denied", { issueKey, branch, denied: deniedPaths });
        }
        return { committed: false, pushed: false, changedFiles: deniedPaths, deniedPaths, pathCheckError, error: String(error) };
      }
    }
  });

  const verifyTool = tool({
    name: "verify_issue",
    description:
      "Run the project's test command on the branch, then verify with SonarQube Cloud. In pullRequest gate mode " +
      "it opens a draft pull request, waits for the quality gate of that PR's analysis and re-queries the fixed " +
      "rule (sonar_after); in branch mode it waits for the branch gate. All must pass before the PR is marked ready.",
    inputSchema: {
      issueKey: "string",
      branch: "string",
      rule: "string",
      file: "string",
      committed: "boolean",
      fixOk: "boolean",
      pathCheckError: "string"
    },
    execute: async ({
      issueKey,
      branch,
      rule,
      file,
      committed,
      fixOk,
      pathCheckError
    }: {
      issueKey: string;
      branch: string;
      rule: string;
      file: string;
      committed?: boolean;
      fixOk?: boolean;
      pathCheckError?: string;
    }) => {
      logger.event("verify.start", { issueKey, branch, gateMode: config.sonar.gateMode });
      const isFalse = (value: unknown): boolean => value === false || value === "false";
      const commitPathCheckError = typeof pathCheckError === "string" ? pathCheckError.trim() : "";
      const pathCheckFailure = (reason: string) => {
        const result = {
          passed: false,
          testsOk: false,
          testsRan: false,
          gateStatus: "NOT_RUN",
          prNumber: null,
          prUrl: "",
          sonarAfter: "skipped",
          deniedPaths: [] as string[],
          pathCheckError: reason,
          output: `protected path guard failed closed: ${reason}`
        };
        logger.event("verify.path-check-failed", { issueKey, branch, reason });
        logger.event("verify.done", { issueKey, ...result });
        return result;
      };
      if (commitPathCheckError) return pathCheckFailure(commitPathCheckError);
      // A committed diff is what gets verified. Tirion exiting non-zero after writing the fix
      // (for example because a cleanup command was denied) should not throw the diff away:
      // tests, the coverage guard, the gate and the Reviewer still decide whether it ships.
      if (isFalse(committed)) {
        const result = {
          passed: false,
          testsOk: false,
          testsRan: false,
          gateStatus: "NOT_RUN",
          prNumber: null,
          prUrl: "",
          sonarAfter: "skipped",
          deniedPaths: [] as string[],
          output: "no approved fix commit to verify"
        };
        logger.event("verify.skipped", { issueKey, reason: "no fix commit", fixOk });
        logger.event("verify.done", { issueKey, ...result });
        return result;
      }
      if (config.mock) {
        await delay(config.stepDelayMs);
        const failing = issueKey === "mock-issue-3" || !branch;
        const draft =
          !failing && config.sonar.gateMode === "pullRequest"
            ? await openPullRequest(config, branch, `fix(sonar): ${issueKey}`, "mock draft PR", { draft: true })
            : null;
        const result = {
          passed: !failing,
          testsOk: true,
          testsRan: true,
          gateStatus: failing ? "ERROR" : "OK",
          prNumber: draft?.number ?? null,
          prUrl: draft?.url ?? "",
          sonarAfter: failing ? "skipped" : "clear",
          deniedPaths: [] as string[],
          output: failing ? "mock: quality gate failed on new cognitive complexity" : "mock: tests and quality gate passed"
        };
        logger.event("verify.done", { issueKey, ...result });
        return result;
      }
      let testsOk = false;
      let testsRan = false;
      try {
        const pathGuard = await guardFixPaths(config);
        if (!pathGuard.ok) {
          if (pathGuard.error) return pathCheckFailure(pathGuard.error);
          const result = {
            passed: false,
            testsOk: false,
            testsRan: false,
            gateStatus: "NOT_RUN",
            prNumber: null,
            prUrl: "",
            sonarAfter: "skipped",
            deniedPaths: pathGuard.denied,
            output: `protected path guard: refusing to test or publish a diff that touches ${pathGuard.denied.join(", ")}`
          };
          logger.event("verify.path-denied", { issueKey, branch, denied: pathGuard.denied });
          logger.event("verify.done", { issueKey, ...result });
          return result;
        }
        const tests = await runTests(config);
        testsRan = true;
        testsOk = tests.ok;
        if (!tests.ok) {
          const result = { passed: false, testsOk: false, testsRan: true, gateStatus: "NOT_RUN", deniedPaths: [] as string[], output: tests.output };
          logger.event("verify.done", { issueKey, ...result });
          return result;
        }
        if (config.coverageGuard) {
          const lcovFile = resolve(config.repoRoot, config.lcovPath);
          if (!existsSync(lcovFile)) {
            const reason = `no coverage report at ${lcovFile}`;
            logger.event("verify.uncharacterized", { issueKey, reason });
            const result = { passed: false, testsOk: true, testsRan: true, gateStatus: "NOT_RUN", deniedPaths: [] as string[], output: `coverage guard: ${reason}` };
            logger.event("verify.done", { issueKey, ...result });
            return result;
          }
          const lcov = readFileSync(lcovFile, "utf8");
          let diff = "";
          try {
            const diffResult = await runCommand(
              "git",
              ["diff", "--unified=0", `origin/${config.github.defaultBranch}..HEAD`],
              { cwd: config.repoRoot, timeoutMs: 30000 }
            );
            if (diffResult.code !== 0) {
              const detail = diffResult.stderr.trim() || `git diff exited with code ${diffResult.code}`;
              const reason = `could not read the branch diff: ${detail}`;
              logger.event("verify.uncharacterized", { issueKey, reason });
              const result = { passed: false, testsOk: true, testsRan: true, gateStatus: "NOT_RUN", deniedPaths: [] as string[], output: `coverage guard: ${reason}` };
              logger.event("verify.done", { issueKey, ...result });
              return result;
            }
            diff = diffResult.stdout;
          } catch (error) {
            const reason = `could not read the branch diff: ${String(error)}`;
            logger.event("verify.uncharacterized", { issueKey, reason });
            const result = { passed: false, testsOk: true, testsRan: true, gateStatus: "NOT_RUN", deniedPaths: [] as string[], output: `coverage guard: ${reason}` };
            logger.event("verify.done", { issueKey, ...result });
            return result;
          }
          const guard = evaluateCoverageGuard({ lcov, diff });
          if (!guard.ok) {
            logger.event("verify.uncharacterized", {
              issueKey,
              reason: guard.reason,
              uncovered: guard.uncovered as unknown as JsonValue
            });
            const result = {
              passed: false,
              testsOk: true,
              testsRan: true,
              gateStatus: "NOT_RUN",
              deniedPaths: [] as string[],
              output: `coverage guard: ${guard.reason}`
            };
            logger.event("verify.done", { issueKey, ...result });
            return result;
          }
        }
        let prNumber: number | null = null;
        let prUrl = "";
        let target: GateTarget = { branch };
        if (config.sonar.gateMode === "pullRequest") {
          const draft = await openPullRequest(
            config,
            branch,
            `fix(sonar): ${issueKey}`,
            [
              `Draft for the Night Shift fix of \`${issueKey}\` (${rule}).`,
              "",
              "Opened so SonarQube Cloud analyses the change. Marked ready only when tests and the quality gate pass."
            ].join("\n"),
            { draft: true }
          );
          if (!draft.opened && !draft.existing) {
            const result = {
              passed: false,
              testsOk: true,
              testsRan: true,
              gateStatus: "NOT_RUN",
              prNumber: null,
              prUrl: "",
              sonarAfter: "skipped",
              deniedPaths: [] as string[],
              output: `could not open a draft pull request: ${draft.output.slice(-300)}`
            };
            logger.event("verify.done", { issueKey, ...result });
            return result;
          }
          prNumber = draft.number;
          prUrl = draft.url;
          logger.event("pr.draft", { issueKey, branch, prUrl, number: prNumber, existing: draft.existing });
          if (prNumber === null) {
            const result = {
              passed: false,
              testsOk: true,
              testsRan: true,
              gateStatus: "NOT_RUN",
              prNumber,
              prUrl,
              sonarAfter: "skipped",
              deniedPaths: [] as string[],
              output: `opened a draft pull request but could not read its number: ${draft.output.slice(-300)}`
            };
            logger.event("verify.done", { issueKey, ...result });
            return result;
          }
          target = { pullRequest: prNumber };
        }
        const gate = await waitForGate(config, target, {
          timeoutMs: config.gateTimeoutMs,
          intervalMs: config.gateIntervalMs
        });
        let passed = gate.status === "OK";
        let sonarAfter: "skipped" | "clear" | "reported" | "unavailable" = "skipped";
        let output = `tests passed; gate ${gate.status}`;
        if (gate.status === "OK") {
          try {
            const stillReported = await countRuleIssues(config, rule, file, target);
            sonarAfter = stillReported === 0 ? "clear" : "reported";
            if (stillReported > 0) {
              passed = false;
              output = `tests passed; gate OK but ${rule} is still reported for ${file} on this analysis`;
            } else {
              output = "tests passed; gate OK; rule no longer reported";
            }
          } catch (error) {
            sonarAfter = "unavailable";
            passed = false;
            output = `tests passed; gate OK but the sonar_after rule re-query failed: ${String(error)}`;
          }
          logger.event("verify.sonar_after", { issueKey, rule, file, sonarAfter, passed });
        }
        const result = {
          passed,
          testsOk: true,
          testsRan: true,
          gateStatus: gate.status,
          prNumber,
          prUrl,
          sonarAfter,
          deniedPaths: [] as string[],
          output
        };
        logger.event("verify.done", { issueKey, ...result, conditions: gate.conditions as unknown as JsonValue });
        return result;
      } catch (error) {
        const result = {
          passed: false,
          testsOk,
          testsRan,
          gateStatus: "ERROR",
          prNumber: null,
          prUrl: "",
          sonarAfter: "skipped",
          deniedPaths: [] as string[],
          output: `verification error: ${String(error)}`
        };
        logger.event("verify.done", { issueKey, ...result });
        return result;
      }
    }
  });

  const publishTool = tool({
    name: "publish_issue",
    description:
      "Record the issue outcome. Opens a pull request only when the fix applied, the Reviewer approved, tests passed " +
      "and the SonarQube quality gate is OK. Always returns the branch to the base branch.",
    inputSchema: {
      issueKey: "string",
      rule: "string",
      message: "string",
      file: "string",
      branch: "string",
      review: "string",
      fixOk: "boolean",
      fixOutcome: "string",
      fixExitCode: "number",
      fixSessionId: "string",
      fixFinalText: "string",
      fixDurationMs: "number",
      committed: "boolean",
      changedFiles: ["string"],
      testsOk: "boolean",
      testsRan: "boolean",
      gateStatus: "string",
      passed: "boolean",
      prNumber: "number",
      prUrl: "string",
      sonarAfter: "string",
      deniedPaths: ["string"],
      pathCheckError: "string",
      commitDeniedPaths: ["string"],
      characterizationFiles: ["string"],
      characterizationNote: "string"
    },
    execute: async (input: {
      issueKey: string;
      rule: string;
      message: string;
      file: string;
      branch: string;
      review: string;
      fixOk: boolean;
      fixOutcome: string;
      fixExitCode: number;
      fixSessionId: string;
      fixFinalText: string;
      fixDurationMs: number;
      committed: boolean;
      changedFiles: string[];
      testsOk: boolean;
      testsRan?: boolean;
      gateStatus: string;
      passed: boolean;
      prNumber: number | null;
      prUrl: string;
      sonarAfter: string;
      deniedPaths?: string[];
      pathCheckError?: string;
      commitDeniedPaths?: string[];
      characterizationFiles?: string[];
      characterizationNote?: string;
    }): Promise<JsonValue> => {
      const rawReview = String(input.review ?? "").trim();
      // Fail closed: only an explicit APPROVE from the Reviewer allows commit/PR.
      // In mock mode the keyless echo model cannot follow the one-line instruction, so
      // the review is treated as approved to exercise the full workflow shape.
      const parsed = parseReview(rawReview);
      const mockUnparseable = config.mock && !/^(APPROVE|REJECT)\b/i.test(rawReview);
      const review = mockUnparseable ? "APPROVE (mock reviewer)" : parsed.text;
      const reviewApproved = mockUnparseable ? true : parsed.verdict === "approve";
      const alreadyFixed = loadAllResults(config, date).filter((result) => result.outcome === "fixed").length;

      let outcome: IssueOutcome;
      let prUrl: string | null = null;
      let note = "";

      const deniedPaths = [
        ...new Set([...(input.commitDeniedPaths ?? []), ...(input.deniedPaths ?? [])].map(String).filter(Boolean))
      ];
      const pathCheckError = typeof input.pathCheckError === "string" ? input.pathCheckError.trim() : "";
      const testsRan = typeof input.testsRan === "boolean" ? input.testsRan : undefined;
      const characterizationFiles = [...new Set((input.characterizationFiles ?? []).map(String).filter(Boolean))];

      if (pathCheckError) {
        outcome = "path-check-failed";
        note = `Path check failed closed: ${pathCheckError}. Tests were not run and no pull request was opened.`;
      } else if (!input.fixOk && !input.committed) {
        outcome = "tirion-failed";
        note = `Tirion exited ${input.fixExitCode} (${input.fixOutcome}). Branch ${input.branch || "(none)"} left for review.`;
      } else if (deniedPaths.length > 0) {
        outcome = "path-refused";
        note = `Refused unsafe fix: diff touches protected path(s) ${deniedPaths.join(", ")}. Nothing was committed, tested or opened.`;
      } else if (!input.committed) {
        outcome = "no-change";
        note = "Tirion finished without changing any file.";
      } else if (!reviewApproved) {
        outcome = "review-rejected";
        note = `Reviewer did not approve the diff: ${review || "(empty response)"}`;
      } else if (!input.testsOk) {
        outcome = "tests-failed";
        note = `Tests failed on ${input.branch}.`;
      } else if (!input.passed) {
        if (input.testsOk === true && input.gateStatus === "NOT_RUN") {
          outcome = "uncharacterized";
          note = `Tests passed but the changed code is not exercised by tests on ${input.branch}.`;
        } else {
          outcome = "gate-failed";
          if (input.sonarAfter === "reported") {
            note = `Quality gate is ${input.gateStatus} and ${input.rule} is still reported for ${input.file} after the fix.`;
          } else if (input.sonarAfter === "unavailable") {
            note = `Quality gate is ${input.gateStatus}, but the sonar_after rule re-query failed; failing closed.`;
          } else {
            note = `Tests passed but the SonarQube quality gate is ${input.gateStatus}.`;
          }
          if (input.prUrl) note += ` Draft pull request left open: ${input.prUrl}`;
        }
      } else if (alreadyFixed >= config.maxPrs) {
        outcome = "pr-cap-reached";
        note = `Nightly PR cap (${config.maxPrs}) reached; branch ${input.branch} left ready for a human.`;
        if (input.prUrl) note += ` Draft pull request left open: ${input.prUrl}`;
      } else {
        const body = [
          `## Night Shift fix for \`${input.issueKey}\``,
          "",
          `**Issue:** ${input.rule} — ${input.message}`,
          `**File:** \`${input.file}\``,
          `**Fixed by:** Tirion (session \`${input.fixSessionId || "n/a"}\`)`,
          `**Reviewer:** ${review}`,
          "",
          "### Verification",
          ...(characterizationFiles.length > 0
            ? [`- Characterization tests (first commit): ${characterizationFiles.map((f) => `\`${f}\``).join(", ")}`]
            : []),
          `- Tests: passed`,
          `- SonarQube quality gate: ${input.gateStatus}`,
          `- Rule re-check after the fix (sonar_after): ${input.sonarAfter}`,
          "",
          "_Opened automatically by the Night Shift crew. Nothing merges until the gate is green._"
        ].join("\n");
        if (config.sonar.gateMode === "pullRequest") {
          // The draft PR's analysis already passed; mark it ready and replace the draft body.
          const ready = await markPullRequestReady(config, input.prNumber, body);
          if (ready.ok) {
            outcome = "fixed";
            prUrl = input.prUrl || null;
            note = `Draft PR marked ready: ${prUrl}`;
          } else {
            outcome = "error";
            note = `Quality gate passed but the draft PR could not be marked ready: ${ready.output.slice(-300)}`;
          }
        } else {
          const pr = await openPullRequest(config, input.branch, `fix(sonar): ${input.issueKey}`, body);
          if (pr.opened || pr.existing) {
            outcome = "fixed";
            prUrl = pr.url;
            note = pr.existing ? `Reused existing PR ${pr.url}` : `Opened PR ${pr.url}`;
          } else {
            outcome = "error";
            note = `Could not open a PR: ${pr.output.slice(-300)}`;
          }
        }
      }

      if (!input.fixOk && input.committed && (outcome === "fixed" || outcome === "error")) {
        note += ` Tirion exited ${input.fixExitCode} (${input.fixOutcome}) after writing the diff; tests, the gate and the Reviewer checked the change anyway.`;
      }

      // Keep draft PR links in the saved result so the report can point at open drafts.
      const draftPrOutcomes: IssueOutcome[] = ["review-rejected", "gate-failed", "pr-cap-reached", "error", "fixed"];
      if (draftPrOutcomes.includes(outcome)) {
        prUrl = prUrl ?? (input.prUrl || null);
      }

      const result: IssueResult = {
        issueKey: input.issueKey,
        rule: input.rule,
        message: input.message,
        file: input.file,
        outcome,
        branch: input.branch,
        changedFiles: input.changedFiles,
        testsOk: input.testsOk,
        ...(testsRan === undefined ? {} : { testsRan }),
        gateStatus: input.gateStatus,
        prUrl,
        review,
        note,
        characterization: {
          files: characterizationFiles,
          note: input.characterizationNote ?? ""
        },
        tirion: {
          ok: input.fixOk,
          exitCode: input.fixExitCode,
          outcome: input.fixOutcome,
          sessionId: input.fixSessionId,
          durationMs: input.fixDurationMs,
          finalText: input.fixFinalText
        },
        at: new Date().toISOString()
      };

      saveIssueResult(config, date, result);
      logger.event("issue.published", {
        issueKey: result.issueKey,
        outcome: result.outcome,
        prUrl: result.prUrl,
        gateStatus: result.gateStatus,
        testsOk: result.testsOk
      });

      await returnToBase(config);
      // IssueResult is plain JSON; cast satisfies the tool contract's JsonValue return type.
      return result as unknown as JsonValue;
    }
  });

  const reviewer = buildReviewer(config);

  const workflow = defineWorkflow({
    id: "nightshift-fix-issue",
    name: "Night Shift: fix one SonarQube issue",
    steps: [
      inputStep("issue"),
      toolStep("branch", prepareBranchTool, {
        arguments: { issueKey: "{{input.key}}" },
        failOnError: false
      }),
      toolStep("characterize", characterizeTool, {
        arguments: {
          issueKey: "{{input.key}}",
          rule: "{{input.rule}}",
          message: "{{input.message}}",
          file: "{{input.file}}",
          line: "{{input.line}}"
        },
        failOnError: false
      }),
      toolStep("fix", tirionFixTool, {
        arguments: {
          issueKey: "{{input.key}}",
          rule: "{{input.rule}}",
          message: "{{input.message}}",
          file: "{{input.file}}",
          line: "{{input.line}}"
        },
        failOnError: false
      }),
      toolStep("diff", diffTool, { failOnError: false }),
      agentStep("review", reviewer, {
        input:
          "Review one autonomous fix.\n" +
          "Issue {{input.key}} ({{input.rule}}): {{input.message}}\n" +
          "File: {{input.file}}\n" +
          "Diff (fix diff first, then the committed characterization tests):\n{{nodes.diff.content.diff}}\n\n" +
          "Reject if the fix weakens or deletes characterization tests or changes behavior for a code smell. " +
          "If the diff was truncated, judge the production hunks that are shown and mention the truncation; " +
          "never reject only because a large test section was cut off. " +
          "Reply with one line: APPROVE or REJECT: <short reason>.",
        retry: { maxAttempts: 2, backoffMs: 2_000 },
        // Fail closed: a Reviewer that cannot answer must never approve a diff.
        onError: () => ({
          update: { content: "REJECT: reviewer agent failed; failing closed." }
        })
      }),
      toolStep("commit", commitTool, {
        arguments: { issueKey: "{{input.key}}", branch: "{{nodes.branch.content.branch}}" },
        failOnError: false
      }),
      toolStep("verify", verifyTool, {
        arguments: {
          issueKey: "{{input.key}}",
          branch: "{{nodes.branch.content.branch}}",
          rule: "{{input.rule}}",
          file: "{{input.file}}",
          committed: "{{nodes.commit.content.committed}}",
          fixOk: "{{nodes.fix.content.ok}}",
          pathCheckError: "{{nodes.commit.content.pathCheckError}}"
        },
        failOnError: false
      }),
      toolStep("publish", publishTool, {
        arguments: {
          issueKey: "{{input.key}}",
          rule: "{{input.rule}}",
          message: "{{input.message}}",
          file: "{{input.file}}",
          branch: "{{nodes.branch.content.branch}}",
          review: "{{nodes.review.content}}",
          fixOk: "{{nodes.fix.content.ok}}",
          fixOutcome: "{{nodes.fix.content.outcome}}",
          fixExitCode: "{{nodes.fix.content.exitCode}}",
          fixSessionId: "{{nodes.fix.content.sessionId}}",
          fixFinalText: "{{nodes.fix.content.finalText}}",
          fixDurationMs: "{{nodes.fix.content.durationMs}}",
          committed: "{{nodes.commit.content.committed}}",
          changedFiles: "{{nodes.commit.content.changedFiles}}",
          testsOk: "{{nodes.verify.content.testsOk}}",
          testsRan: "{{nodes.verify.content.testsRan}}",
          gateStatus: "{{nodes.verify.content.gateStatus}}",
          passed: "{{nodes.verify.content.passed}}",
          prNumber: "{{nodes.verify.content.prNumber}}",
          prUrl: "{{nodes.verify.content.prUrl}}",
          sonarAfter: "{{nodes.verify.content.sonarAfter}}",
          deniedPaths: "{{nodes.verify.content.deniedPaths}}",
          pathCheckError: "{{nodes.verify.content.pathCheckError}}",
          commitDeniedPaths: "{{nodes.commit.content.deniedPaths}}",
          characterizationFiles: "{{nodes.characterize.content.files}}",
          characterizationNote: "{{nodes.characterize.content.reason}}"
        },
        failOnError: false
      }),
      outputStep("result", { inputFrom: "nodes.publish.content" })
    ]
  });

  return {
    workflow,
    agents: [reviewer.spec],
    tools: [prepareBranchTool, characterizeTool, tirionFixTool, diffTool, commitTool, verifyTool, publishTool]
  };
}

export interface IssueRunSummary {
  issueKey: string;
  status: string;
  resumedFrom: number | null;
  result: IssueResult | undefined;
}

/** Run or resume the workflow for one issue, persisting checkpoints as it goes. */
export async function runIssue(
  deps: IssueWorkflowDeps,
  issue: NightIssue
): Promise<IssueRunSummary> {
  const { config, logger, date } = deps;
  const existing = loadIssueResult(config, date, issue.key);
  if (existing) {
    return { issueKey: issue.key, status: "cached", resumedFrom: null, result: existing };
  }

  const { workflow, agents, tools } = buildIssueWorkflow(deps);
  const runtime = createRuntime(config, tools, { logger, issueKey: issue.key });
  const ckptFile = checkpointPath(config, date, issue.key);
  const runner = new AgentWorkflowRunner({
    runtime,
    agents,
    // Our tool steps are idempotent (deterministic branch names, existing-PR lookup, atomic result
    // files), so an in-flight step is deliberately re-run on resume instead of being refused by the
    // tool journal. `false` records that choice and silences the absent-journal warning.
    journal: false,
    onEvent: checkpointSaver(ckptFile, logger, issue.key, splitModelRoute(config.reviewerModel || config.model))
  });

  const saved = readJson<SavedCheckpoint>(ckptFile);
  const input = { input: issueInput(issue) as JsonValue };

  let run;
  if (saved?.checkpoint && saved.checkpoint.phase !== "finished") {
    logger.event("issue.resume", {
      issueKey: issue.key,
      superstep: saved.checkpoint.superstep,
      completed: saved.checkpoint.completedNodeIds,
      next: saved.checkpoint.nextNodeIds
    });
    run = await runner.resume(workflow.workflow, input, { checkpoint: saved.checkpoint });
  } else {
    logger.event("issue.start", { issueKey: issue.key, rule: issue.rule, file: issue.file });
    run = await runner.run(workflow.workflow, input);
  }

  logger.event("issue.workflow.finished", { issueKey: issue.key, status: run.status });
  const result = loadIssueResult(config, date, issue.key);
  return {
    issueKey: issue.key,
    status: run.status,
    resumedFrom: saved?.checkpoint?.superstep ?? null,
    result
  };
}
