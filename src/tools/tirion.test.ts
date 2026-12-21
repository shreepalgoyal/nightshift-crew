import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../test-utils.js";
import { buildCharacterizePrompt, buildFixPrompt, extractTirionRoutes, runTirion, tirionChildEnv } from "./tirion.js";

const FAKE_TIRION = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const prompt = args[args.indexOf("--prompt") + 1] ?? "";
const mode = prompt.split(" ")[0];
if (mode === "SLEEP") {
  setTimeout(() => process.stdout.write(JSON.stringify({ final_text: "late" })), 10000);
} else if (mode === "PLAIN") {
  process.stdout.write("plain answer");
} else if (mode === "BADJSON") {
  process.stdout.write("{not json");
} else if (mode === "FAIL") {
  process.stderr.write("provider exploded");
  process.exit(1);
} else if (mode === "RETRY") {
  const file = process.env.FAKE_STATE;
  const n = fs.existsSync(file) ? Number(fs.readFileSync(file, "utf8")) : 0;
  fs.writeFileSync(file, String(n + 1));
  if (n < 2) process.exit(75);
  process.stdout.write(JSON.stringify({ final_text: "recovered", outcome: "completed", session_id: "s-retry" }));
} else if (mode === "ROUTE") {
  process.stdout.write(JSON.stringify({
    final_text: "routed", outcome: "completed", session_id: "s-route",
    provider: "openrouter",
    configured_model: "deepseek/deepseek-v4.1-flash-1214",
    effective_model: "deepseek/deepseek-v4.1-flash-1214",
    usage: {
      turn: { provider_requests: [{ requested_provider: "openrouter", requested_model: "deepseek/deepseek-v4.1-flash-1214", served_provider: "modelrun", served_model: "deepseek/deepseek-v4.1-flash-1214" }] },
      session: { provider_requests: [
        { requested_provider: "openrouter", requested_model: "deepseek/deepseek-v4.1-flash-1214", served_provider: "modelrun", served_model: "deepseek/deepseek-v4.1-flash-1214" },
        { requested_provider: "openrouter", requested_model: "deepseek/deepseek-v4.1-flash-1214", served_provider: "modelrun", served_model: "deepseek/deepseek-v4.1-flash-1214" }
      ] }
    }
  }));
} else if (mode === "OBJOUT") {
  process.stdout.write(JSON.stringify({ final_text: "partial", outcome: { status: "failed" }, session_id: "s-obj" }));
} else if (mode === "ENV") {
  process.stdout.write(JSON.stringify({ final_text: JSON.stringify({
    sonar: process.env.SONAR_TOKEN ?? null,
    gh: process.env.GITHUB_TOKEN ?? null,
    openai: process.env.OPENAI_API_KEY ?? null,
    extra: process.env.EXTRA_FLAG ?? null,
    offline: process.env.npm_config_offline ?? null,
    args,
  }) }));
} else {
  process.stdout.write(JSON.stringify({ final_text: "ok", outcome: "completed", session_id: "s1", usage: { tokens: 3 } }));
}
`;

function fakeTirion(): string {
  const dir = tempDir("nightshift-tirion-bin-");
  const bin = join(dir, "fake-tirion");
  writeFileSync(bin, FAKE_TIRION);
  chmodSync(bin, 0o755);
  return bin;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("buildCharacterizePrompt", () => {
  it("asks for passing test-only characterization tests on the unchanged code", () => {
    const prompt = buildCharacterizePrompt({
      key: "AY-2",
      rule: "javascript:S3776",
      message: "Refactor this function",
      file: "src/a.js",
      line: 20
    });
    expect(prompt).toContain("characterization tests");
    expect(prompt).toContain("Only modify test files");
    expect(prompt).toContain("Tests must pass on the current, unchanged code");
    expect(prompt).toContain("Never modify .github/**");
    expect(prompt).toContain("Do not run formatters, linters, or npx");
    expect(prompt).toContain("Do not commit, push, or open a pull request");
  });
});

describe("buildFixPrompt", () => {
  it("includes the issue, location and guard rails", () => {
    const prompt = buildFixPrompt({ key: "AY-1", rule: "typescript:S1854", message: "unused", file: "src/a.ts", line: 12 });
    expect(prompt).toContain("Issue: AY-1");
    expect(prompt).toContain("Rule: typescript:S1854");
    expect(prompt).toContain("Location: src/a.ts:12");
    expect(prompt).toContain("Problem: unused");
    expect(prompt).toContain("Do not commit, push, or open a pull request");
    expect(prompt).toContain("Never modify .github/**, lockfiles, package.json, or sonar-project.properties");
    expect(prompt).toContain("Do not run formatters, linters, or npx");
    expect(prompt).toContain("Do not create or delete temporary files outside the repository");
  });

  it("omits the line number when SonarQube reports none", () => {
    const prompt = buildFixPrompt({ key: "k", rule: "r", message: "m", file: "src/b.ts", line: 0 });
    expect(prompt).toContain("Location: src/b.ts\n");
  });
});

describe("tirionChildEnv", () => {
  it("withholds crew secrets while keeping model provider keys", () => {
    const env = tirionChildEnv(
      {
        PATH: "/bin",
        OPENAI_API_KEY: "keep-me",
        SONAR_TOKEN: "hide",
        GITHUB_TOKEN: "hide",
        GH_TOKEN: "hide",
        SLACK_WEBHOOK_URL: "hide",
        DISCORD_WEBHOOK_URL: "hide"
      },
      { EXTRA_FLAG: "1" }
    );
    expect(env).toEqual({ PATH: "/bin", OPENAI_API_KEY: "keep-me", EXTRA_FLAG: "1" });
  });
});

describe("runTirion", () => {
  const bin = fakeTirion();

  it("parses the result-json output", async () => {
    const result = await runTirion({ bin, prompt: "FIX", cwd: tempDir(), timeoutMs: 5_000 });
    expect(result).toMatchObject({
      ok: true,
      exitCode: 0,
      outcome: "completed",
      finalText: "ok",
      sessionId: "s1",
      timedOut: false,
      attempts: 1
    });
    expect(result.usage).toEqual({ tokens: 3 });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("records the provider, model and served routes from result-json", async () => {
    const result = await runTirion({ bin, prompt: "ROUTE", cwd: tempDir(), timeoutMs: 5_000 });
    expect(result.provider).toBe("openrouter");
    expect(result.configuredModel).toBe("deepseek/deepseek-v4.1-flash-1214");
    expect(result.effectiveModel).toBe("deepseek/deepseek-v4.1-flash-1214");
    expect(result.routes).toEqual([
      {
        requestedProvider: "openrouter",
        requestedModel: "deepseek/deepseek-v4.1-flash-1214",
        servedProvider: "modelrun",
        servedModel: "deepseek/deepseek-v4.1-flash-1214"
      }
    ]);
    expect(extractTirionRoutes({ session: { provider_requests: "bad" } })).toEqual([]);
    expect(extractTirionRoutes(null)).toEqual([]);
  });

  it("falls back to plain text when stdout is not JSON", async () => {
    const plain = await runTirion({ bin, prompt: "PLAIN", cwd: tempDir(), timeoutMs: 5_000 });
    expect(plain).toMatchObject({ ok: true, finalText: "plain answer", outcome: "completed", sessionId: "" });
    const bad = await runTirion({ bin, prompt: "BADJSON", cwd: tempDir(), timeoutMs: 5_000 });
    expect(bad).toMatchObject({ ok: true, finalText: "{not json", outcome: "completed" });
  });

  it("flattens an object-valued outcome into readable text", async () => {
    const result = await runTirion({ bin, prompt: "OBJOUT", cwd: tempDir(), timeoutMs: 5_000 });
    expect(result.outcome).toBe("failed");
    expect(result.finalText).toBe("partial");
  });

  it("reports a failing run with stderr tail", async () => {
    const result = await runTirion({ bin, prompt: "FAIL", cwd: tempDir(), timeoutMs: 5_000 });
    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(result.outcome).toBe("failed");
    expect(result.stderrTail).toContain("provider exploded");
  });

  it("resolves cleanly when the binary is missing", async () => {
    const result = await runTirion({ bin: "/nonexistent/tirion-bin", prompt: "FIX", cwd: tempDir(), timeoutMs: 1_000 });
    expect(result.ok).toBe(false);
    expect(result.exitCode).toBeNull();
    expect(result.stderrTail).toMatch(/ENOENT|not found/i);
  });

  it("kills a hung run after the timeout", async () => {
    const result = await runTirion({ bin, prompt: "SLEEP", cwd: tempDir(), timeoutMs: 150 });
    expect(result.ok).toBe(false);
    expect(result.timedOut).toBe(true);
    expect(result.outcome).toBe("timed_out");
    expect(result.durationMs).toBeLessThan(5_000);
  });

  it("retries exit code 75 and reports each retry", async () => {
    const state = join(tempDir(), "count");
    const onRetry = vi.fn();
    const result = await runTirion({
      bin,
      prompt: "RETRY",
      cwd: tempDir(),
      timeoutMs: 5_000,
      env: { FAKE_STATE: state },
      retries: 2,
      retryDelayMs: 0,
      onRetry
    });
    expect(result).toMatchObject({ ok: true, finalText: "recovered", attempts: 3, sessionId: "s-retry" });
    expect(onRetry).toHaveBeenCalledTimes(2);
    expect(readFileSync(state, "utf8")).toBe("3");
  });

  it("does not retry non-transient failures", async () => {
    const onRetry = vi.fn();
    const result = await runTirion({ bin, prompt: "FAIL", cwd: tempDir(), timeoutMs: 5_000, retries: 2, retryDelayMs: 0, onRetry });
    expect(result.attempts).toBe(1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("hides crew tokens from the child environment", async () => {
    vi.stubEnv("SONAR_TOKEN", "sonar-secret");
    vi.stubEnv("GITHUB_TOKEN", "gh-secret");
    vi.stubEnv("OPENAI_API_KEY", "model-key");
    const result = await runTirion({
      bin,
      prompt: "ENV",
      cwd: tempDir(),
      timeoutMs: 5_000,
      env: { EXTRA_FLAG: "1" }
    });
    const env = JSON.parse(result.finalText);
    expect(env).toMatchObject({ sonar: null, gh: null, openai: "model-key", extra: "1", offline: "true" });
    expect(env.args).toContain("--prompt-permission-mode");
    expect(env.args).toContain("fail-on-ask");
    expect(env.args).toContain("result-json");
  });
});
