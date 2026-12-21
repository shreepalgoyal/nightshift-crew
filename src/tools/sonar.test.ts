import { afterEach, describe, expect, it, vi } from "vitest";
import { mockConfig } from "../test-utils.js";
import {
  countRuleIssues,
  getGateStatus,
  isSafeToFix,
  listIssues,
  listIssuesWithTotal,
  normalizeIssue,
  waitForGate,
  type SonarIssue
} from "./sonar.js";

const rawIssue: SonarIssue = {
  key: "AY-1",
  rule: "typescript:S1854",
  message: "Remove this useless assignment.",
  component: "my_project:src/greet.ts",
  line: 12,
  severity: "MAJOR",
  type: "CODE_SMELL"
};

const SONAR = {
  hostUrl: "https://sonar.test",
  region: "us",
  gateMode: "pullRequest" as const,
  token: "secret-token",
  projectKey: "my_project",
  organization: "my-org"
};

function liveConfig(overrides: Record<string, unknown> = {}) {
  return mockConfig("/tmp/sonar-test", {
    mock: false,
    sonar: SONAR,
    ...overrides
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("issue safety filter and normalization", () => {
  it("keeps ordinary code smells", () => {
    expect(isSafeToFix(rawIssue)).toBe(true);
  });

  it("refuses vulnerabilities, hotspots, risky wording and unkeyed components", () => {
    expect(isSafeToFix({ ...rawIssue, type: "VULNERABILITY" })).toBe(false);
    expect(isSafeToFix({ ...rawIssue, type: "SECURITY_HOTSPOT" })).toBe(false);
    expect(isSafeToFix({ ...rawIssue, message: "Hardcoded password detected" })).toBe(false);
    expect(isSafeToFix({ ...rawIssue, message: "Possible SQL injection" })).toBe(false);
    expect(isSafeToFix({ ...rawIssue, rule: "xss:1", message: "untrusted input" })).toBe(false);
    expect(isSafeToFix({ ...rawIssue, component: "no-colon" })).toBe(false);
  });

  it("strips the project key from the component path and fills defaults", () => {
    expect(normalizeIssue(rawIssue)).toEqual({
      key: "AY-1",
      rule: "typescript:S1854",
      message: "Remove this useless assignment.",
      file: "src/greet.ts",
      line: 12,
      severity: "MAJOR",
      type: "CODE_SMELL"
    });
    expect(normalizeIssue({ key: "k", rule: "r", message: "m", component: "comp" })).toMatchObject({
      file: "comp",
      line: 0,
      severity: "MINOR",
      type: "CODE_SMELL"
    });
  });
});

describe("listIssues", () => {
  it("returns canned issues in mock mode", async () => {
    const issues = await listIssues(mockConfig("/tmp/sonar-test"), 10);
    expect(issues.map((issue) => issue.key)).toEqual(["mock-issue-1", "mock-issue-2", "mock-issue-3"]);
  });

  it("returns the Sonar total alongside the issues, falling back to issues.length", async () => {
    const mock = await listIssuesWithTotal(mockConfig("/tmp/sonar-test"), 10);
    expect(mock.total).toBe(3);
    expect(mock.issues.map((issue) => issue.key)).toEqual(["mock-issue-1", "mock-issue-2", "mock-issue-3"]);

    const withTotal = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ issues: [rawIssue], total: 212 }) });
    vi.stubGlobal("fetch", withTotal);
    await expect(listIssuesWithTotal(liveConfig(), 40)).resolves.toEqual({ issues: [rawIssue], total: 212 });

    const withoutTotal = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ issues: [rawIssue] }) });
    vi.stubGlobal("fetch", withoutTotal);
    await expect(listIssuesWithTotal(liveConfig(), 40)).resolves.toEqual({ issues: [rawIssue], total: 1 });
  });

  it("queries the SonarQube web API with auth and scope filters", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ issues: [rawIssue] })
    });
    vi.stubGlobal("fetch", fetchMock);
    const issues = await listIssues(liveConfig(), 4);
    expect(issues).toEqual([rawIssue]);

    const url = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(url.origin + url.pathname).toBe("https://sonar.test/api/issues/search");
    expect(url.searchParams.get("componentKeys")).toBe("my_project");
    expect(url.searchParams.get("organization")).toBe("my-org");
    expect(url.searchParams.get("statuses")).toBe("OPEN,CONFIRMED");
    expect(url.searchParams.get("types")).toBe("BUG,CODE_SMELL");
    expect(url.searchParams.get("ps")).toBe("20");
    expect(url.searchParams.get("s")).toBe("SEVERITY");
    const headers = (fetchMock.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Basic ${Buffer.from("secret-token:").toString("base64")}`);
  });

  it("caps the page size at 100 and omits organization when unset", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    const issues = await listIssues(
      liveConfig({ sonar: { ...SONAR, organization: "" } }),
      40
    );
    expect(issues).toEqual([]);
    const url = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(url.searchParams.get("ps")).toBe("100");
    expect(url.searchParams.has("organization")).toBe(false);
  });

  it("fails clearly without credentials or on an HTTP error", async () => {
    await expect(listIssues(liveConfig({ sonar: { ...SONAR, token: "", projectKey: "p" } }), 5))
      .rejects.toThrow(/SONAR_TOKEN and SONAR_PROJECT_KEY/);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 401, text: async () => "unauthorized" }));
    await expect(listIssues(liveConfig(), 5)).rejects.toThrow(/401 unauthorized/);
  });
});

describe("quality gate", () => {
  it("returns OK in mock mode without calling the API", async () => {
    await expect(getGateStatus(mockConfig("/tmp/sonar-test"), { branch: "nightshift/x" })).resolves.toEqual({ status: "OK", conditions: [] });
  });

  it("parses the project status payload for a branch", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        projectStatus: {
          status: "ERROR",
          conditions: [{ metricKey: "new_coverage", status: "ERROR", actualValue: "10.0", errorThreshold: "80" }]
        }
      })
    });
    vi.stubGlobal("fetch", fetchMock);
    const gate = await getGateStatus(liveConfig(), { branch: "nightshift/AY-1" });
    expect(gate.status).toBe("ERROR");
    expect(gate.conditions[0]).toMatchObject({ metricKey: "new_coverage", errorThreshold: "80" });
    const url = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(url.pathname).toBe("/api/qualitygates/project_status");
    expect(url.searchParams.get("projectKey")).toBe("my_project");
    expect(url.searchParams.get("branch")).toBe("nightshift/AY-1");
    expect(url.searchParams.has("pullRequest")).toBe(false);
  });

  it("parses the project status payload for a pull request", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ projectStatus: { status: "OK", conditions: [] } })
    });
    vi.stubGlobal("fetch", fetchMock);
    const gate = await getGateStatus(liveConfig(), { pullRequest: 12 });
    expect(gate).toEqual({ status: "OK", conditions: [] });
    const url = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(url.pathname).toBe("/api/qualitygates/project_status");
    expect(url.searchParams.get("pullRequest")).toBe("12");
    expect(url.searchParams.has("branch")).toBe(false);
  });

  it("uses the configured host, including the US region host", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    await getGateStatus(liveConfig({ sonar: { ...SONAR, hostUrl: "https://sonarqube.us", region: "us" } }), { pullRequest: "7" });
    const url = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(url.origin).toBe("https://sonarqube.us");
    expect(url.searchParams.get("pullRequest")).toBe("7");
  });

  it("reports NONE when the analysis has not arrived yet", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    await expect(getGateStatus(liveConfig(), { branch: "nightshift/x" })).resolves.toEqual({ status: "NONE", conditions: [] });
  });

  it("throws on missing credentials or HTTP errors", async () => {
    await expect(getGateStatus(liveConfig({ sonar: { ...SONAR, token: "", projectKey: "" } }))).rejects.toThrow(/required/);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500, text: async () => "boom" }));
    await expect(getGateStatus(liveConfig())).rejects.toThrow(/500 boom/);
  });

  it("polls a branch until the gate leaves NONE", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ projectStatus: { status: "NONE", conditions: [] } }) })
      .mockRejectedValueOnce(new Error("transient"))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ projectStatus: { status: "OK", conditions: [] } }) });
    vi.stubGlobal("fetch", fetchMock);
    const gate = await waitForGate(liveConfig(), { branch: "nightshift/x" }, { timeoutMs: 500, intervalMs: 1 });
    expect(gate.status).toBe("OK");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const url = new URL(fetchMock.mock.calls[2]![0] as string);
    expect(url.searchParams.get("branch")).toBe("nightshift/x");
  });

  it("polls a pull request until its analysis gate leaves NONE", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ projectStatus: { status: "NONE", conditions: [] } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ projectStatus: { status: "ERROR", conditions: [] } }) });
    vi.stubGlobal("fetch", fetchMock);
    const gate = await waitForGate(liveConfig(), { pullRequest: 42 }, { timeoutMs: 500, intervalMs: 1 });
    expect(gate.status).toBe("ERROR");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const call of fetchMock.mock.calls) {
      const url = new URL(call[0] as string);
      expect(url.searchParams.get("pullRequest")).toBe("42");
      expect(url.searchParams.has("branch")).toBe(false);
    }
  });

  it("returns NONE when the deadline passes without an analysis", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ projectStatus: { status: "NONE", conditions: [] } }) });
    vi.stubGlobal("fetch", fetchMock);
    const gate = await waitForGate(liveConfig(), { branch: "nightshift/x" }, { timeoutMs: 0, intervalMs: 2 });
    expect(gate.status).toBe("NONE");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("sonar_after rule re-query", () => {
  it("returns 0 in mock mode", async () => {
    await expect(countRuleIssues(mockConfig("/tmp/sonar-test"), "typescript:S1854", "src/greet.ts", { pullRequest: 1 })).resolves.toBe(0);
  });

  it("re-queries the rule for the component on the pull request analysis", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ total: 1, issues: [] }) });
    vi.stubGlobal("fetch", fetchMock);
    const total = await countRuleIssues(liveConfig(), "typescript:S1854", "src/greet.ts", { pullRequest: 12 });
    expect(total).toBe(1);
    const url = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(url.origin + url.pathname).toBe("https://sonar.test/api/issues/search");
    expect(url.searchParams.get("componentKeys")).toBe("my_project:src/greet.ts");
    expect(url.searchParams.get("rules")).toBe("typescript:S1854");
    expect(url.searchParams.get("statuses")).toBe("OPEN,CONFIRMED");
    expect(url.searchParams.get("pullRequest")).toBe("12");
    expect(url.searchParams.has("branch")).toBe(false);
    const headers = (fetchMock.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Basic ${Buffer.from("secret-token:").toString("base64")}`);
  });

  it("scopes the re-query to a branch in branch mode", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ total: 0 }) });
    vi.stubGlobal("fetch", fetchMock);
    await expect(countRuleIssues(liveConfig(), "typescript:S1854", "src/greet.ts", { branch: "nightshift/x" })).resolves.toBe(0);
    const url = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(url.searchParams.get("branch")).toBe("nightshift/x");
    expect(url.searchParams.has("pullRequest")).toBe(false);
  });

  it("throws on missing credentials or HTTP errors", async () => {
    await expect(countRuleIssues(liveConfig({ sonar: { ...SONAR, token: "", projectKey: "" } }), "r", "f.ts", { pullRequest: 1 })).rejects.toThrow(/required/);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 403, text: async () => "forbidden" }));
    await expect(countRuleIssues(liveConfig(), "r", "f.ts", { pullRequest: 1 })).rejects.toThrow(/403 forbidden/);
  });
});
