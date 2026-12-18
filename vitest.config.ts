import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Pin crew settings to their documented defaults so a developer's local `.env`
    // (loaded by src/config.ts via process.loadEnvFile, which respects pre-set vars)
    // can never change what the tests expect.
    env: {
      NIGHTSHIFT_INTERVAL_MS: "900000",
      NIGHTSHIFT_ISSUES_PER_RUN: "0",
      NIGHTSHIFT_ISSUE_SPACING_MS: "0",
      NIGHTSHIFT_MAX_ISSUES: "8",
      NIGHTSHIFT_MAX_PRS: "3",
      NIGHTSHIFT_GATE_TIMEOUT_MS: "600000",
      NIGHTSHIFT_GATE_MODE: "pullRequest",
      SONAR_REGION: "us",
      SONAR_HOST_URL: "https://sonarqube.us",
      SONAR_TOKEN: "",
      SONAR_PROJECT_KEY: "",
      SONAR_ORGANIZATION: ""
    },
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      reportsDirectory: "coverage",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/test-utils.ts"],
      reportsToSummary: true
    }
  }
});
