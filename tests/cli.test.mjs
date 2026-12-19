import { test, describe, before, after, beforeEach, afterEach } from "node:test";
import { strictEqual, deepStrictEqual, ok, rejects, doesNotReject } from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCliArgs, scanCommand, runCommand, reportCommand, isMain } from "../src/cli.mjs";

describe("cli.mjs", () => {
  let tempDir;
  let originalFetch;
  let originalConsoleLog;
  let originalConsoleError;
  let consoleLogs;
  let consoleErrors;

  before(() => {
    originalFetch = globalThis.fetch;
    originalConsoleLog = console.log;
    originalConsoleError = console.error;
  });

  after(() => {
    globalThis.fetch = originalFetch;
    console.log = originalConsoleLog;
    console.error = originalConsoleError;
  });

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "nightshift-test-"));
    consoleLogs = [];
    consoleErrors = [];
    console.log = (...args) => consoleLogs.push(args.map(a => typeof a === "object" ? JSON.stringify(a) : String(a)).join(" "));
    console.error = (...args) => consoleErrors.push(args.map(a => typeof a === "object" ? JSON.stringify(a) : String(a)).join(" "));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
    console.log = originalConsoleLog;
    console.error = originalConsoleError;
  });

  describe("parseCliArgs", () => {
    test("parses scan command with flags", () => {
      const result = parseCliArgs(["scan", "--secrets", "/path/secrets.json", "--branch", "develop"]);
      deepStrictEqual(result, {
        command: "scan",
        flags: { secrets: "/path/secrets.json", branch: "develop" }
      });
    });

    test("parses run command with boolean flags and --target", () => {
      const result = parseCliArgs(["run", "--offline", "--dry-run", "--run-id", "test-run", "--hours", "8", "--target", "/tmp/external-repo"]);
      deepStrictEqual(result, {
        command: "run",
        flags: { offline: true, "dry-run": true, "run-id": "test-run", hours: "8", target: "/tmp/external-repo" }
      });
    });

    test("parses report command", () => {
      const result = parseCliArgs(["report", "--run-id", "run-123", "--state-dir", "custom-state", "--reports-dir", "custom-reports"]);
      deepStrictEqual(result, {
        command: "report",
        flags: { "run-id": "run-123", "state-dir": "custom-state", "reports-dir": "custom-reports" }
      });
    });

    test("handles positional fallback for unknown command", () => {
      const result = parseCliArgs(["unknown", "--flag", "value"]);
      deepStrictEqual(result, {
        command: "unknown",
        flags: { flag: "value" }
      });
    });

    test("handles flags without values as booleans", () => {
      const result = parseCliArgs(["scan", "--verbose", "--debug"]);
      deepStrictEqual(result, {
        command: "scan",
        flags: { verbose: true, debug: true }
      });
    });

    test("handles empty args", () => {
      const result = parseCliArgs([]);
      deepStrictEqual(result, { command: null, flags: {} });
    });
  });

  describe("isMain", () => {
    test("returns false when imported in test", () => {
      strictEqual(isMain(), false);
    });
  });

  describe("scanCommand", () => {
    let secretsPath;

    beforeEach(async () => {
      secretsPath = join(tempDir, "secrets.json");
      await writeFile(secretsPath, JSON.stringify({
        SONAR_TOKEN: "test-token",
        SONAR_PROJECT_KEY: "test-project",
        SONAR_ORG: "test-org"
      }));
    });

    test("runs scan with mocked fetch returning Quality Gate OK, metrics, and open issues", async () => {
      const mockQualityGate = { status: "OK", passed: true };
      const mockMeasures = [{ metric: "bugs", value: "0" }, { metric: "code_smells", value: "5" }];
      const mockIssues = [
        { key: "ISSUE-1", rule: "rule1", severity: "MAJOR", component: "file.ts", line: 10, message: "Issue 1" },
        { key: "ISSUE-2", rule: "rule2", severity: "MINOR", component: "file.ts", line: 20, message: "Issue 2" }
      ];

      let callCount = 0;
      globalThis.fetch = async (url) => {
        callCount++;
        if (url.includes("qualitygates")) {
          return { ok: true, json: async () => ({ projectStatus: { status: "OK" } }) };
        }
        if (url.includes("measures")) {
          return { ok: true, json: async () => ({ component: { measures: mockMeasures } }) };
        }
        if (url.includes("issues")) {
          return { ok: true, json: async () => ({ issues: mockIssues, paging: { pageIndex: 1, pageSize: 20, total: 2 } }) };
        }
        return { ok: false, status: 404 };
      };

      await scanCommand({ secrets: secretsPath, branch: "main" });

      strictEqual(callCount, 3);
      strictEqual(consoleLogs.length, 1);
      const output = JSON.parse(consoleLogs[0]);
      deepStrictEqual(output.qualityGate, mockQualityGate);
      deepStrictEqual(output.metrics, { bugs: 0, code_smells: 5 });
      strictEqual(output.topIssues.length, 2);
      strictEqual(output.topIssues[0].key, "ISSUE-1");
      strictEqual(output.topIssues[1].key, "ISSUE-2");
    });

    test("exits with error when secrets missing required fields", async () => {
      const badSecretsPath = join(tempDir, "bad-secrets.json");
      await writeFile(badSecretsPath, JSON.stringify({}));
      const prevProject = process.env.SONAR_PROJECT_KEY;
      const prevProjectAlt = process.env.SONAR_PROJECT;
      const prevToken = process.env.SONAR_TOKEN;
      const prevExit = process.exit;
      delete process.env.SONAR_PROJECT_KEY;
      delete process.env.SONAR_PROJECT;
      delete process.env.SONAR_TOKEN;
      process.exit = (code) => { throw new Error(`EXIT_${code}`); };
      try {
        await rejects(scanCommand({ secrets: badSecretsPath }), /EXIT_1/);
        ok(consoleErrors.some((line) => line.includes("Missing SONAR_PROJECT_KEY")));
      } finally {
        process.exit = prevExit;
        if (prevProject !== undefined) process.env.SONAR_PROJECT_KEY = prevProject;
        if (prevProjectAlt !== undefined) process.env.SONAR_PROJECT = prevProjectAlt;
        if (prevToken !== undefined) process.env.SONAR_TOKEN = prevToken;
      }
    });
  });

  describe("runCommand", () => {
    let secretsPath;
    let backlogPath;
    let stateDir;
    let reportsDir;

    beforeEach(async () => {
      secretsPath = join(tempDir, "secrets.json");
      await writeFile(secretsPath, JSON.stringify({
        SONAR_TOKEN: "test-token",
        SONAR_PROJECT_KEY: "test-project"
      }));

      backlogPath = join(tempDir, "backlog.json");
      await writeFile(backlogPath, JSON.stringify([
        { key: "TASK-1", title: "Task 1", type: "BUG" },
        { key: "TASK-2", title: "Task 2", type: "CODE_SMELL" }
      ]));

      stateDir = join(tempDir, "state");
      reportsDir = join(tempDir, "reports");
      await mkdir(stateDir, { recursive: true });
      await mkdir(reportsDir, { recursive: true });
    });

    test("runs offline with dry-run, prints summary JSON and generates temp report", async () => {
      await runCommand({
        secrets: secretsPath,
        backlog: backlogPath,
        offline: "true",
        "dry-run": "true",
        "run-id": "test-run-123",
        "state-dir": stateDir,
        "reports-dir": reportsDir,
        hours: "1",
        "pace-sec": "0",
        "max-tasks": "10"
      });

      strictEqual(consoleLogs.length, 1);
      const summary = JSON.parse(consoleLogs[0]);
      ok(summary.runId);
      ok(["completed", "running", "failed", "interrupted", "unknown"].includes(summary.status));
      ok(typeof summary.tasksTotal === "number");
      ok(typeof summary.tasksMerged === "number");
      ok(typeof summary.tasksRejected === "number");
      ok(typeof summary.tasksPending === "number");

      // Check that state file was created
      const stateFiles = await import("node:fs/promises").then(fs => fs.readdir(stateDir));
      ok(stateFiles.length > 0, "State file should be created");
    });

    test("handles --target flag with offline dry-run", async () => {
      const externalDir = join(tempDir, "external-repo");
      await mkdir(externalDir, { recursive: true });
      await runCommand({
        secrets: secretsPath,
        backlog: backlogPath,
        offline: "true",
        "dry-run": "true",
        "run-id": "target-run-1",
        "state-dir": stateDir,
        "reports-dir": reportsDir,
        target: externalDir,
        "pace-sec": "0"
      });
      const summary = JSON.parse(consoleLogs[0]);
      strictEqual(summary.runId, "target-run-1");
      strictEqual(summary.status, "completed");
    });

    test("handles missing backlog file gracefully", async () => {
      const missingBacklogPath = join(tempDir, "missing.json");
      await rejects(
        runCommand({
          secrets: secretsPath,
          backlog: missingBacklogPath,
          offline: "true",
          "dry-run": "true",
          "state-dir": stateDir,
          "reports-dir": reportsDir
        }),
        /ENOENT|no such file/
      );
    });
  });

  describe("reportCommand", () => {
    let stateDir;
    let reportsDir;
    let runId;

    beforeEach(async () => {
      stateDir = join(tempDir, "state");
      reportsDir = join(tempDir, "reports");
      await mkdir(stateDir, { recursive: true });
      await mkdir(reportsDir, { recursive: true });

      runId = "test-run-report";
      const statePath = join(stateDir, `${runId}.json`);
      const runLogPath = join(stateDir, `${runId}.jsonl`);

      await writeFile(statePath, JSON.stringify({
        runId,
        status: "completed",
        tasks: [
          { key: "TASK-1", status: "merged", title: "Fix bug" },
          { key: "TASK-2", status: "rejected", title: "Refactor" }
        ],
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString()
      }));

      await writeFile(runLogPath, JSON.stringify({ type: "start", runId, timestamp: new Date().toISOString() }) + "\n" +
        JSON.stringify({ type: "task", taskKey: "TASK-1", status: "merged", timestamp: new Date().toISOString() }) + "\n" +
        JSON.stringify({ type: "end", runId, timestamp: new Date().toISOString() }));
    });

    test("generates Markdown and HTML report files from temp state/events", async () => {
      await reportCommand({
        "run-id": runId,
        "state-dir": stateDir,
        "reports-dir": reportsDir
      });

      strictEqual(consoleLogs.length, 1);
      const output = JSON.parse(consoleLogs[0]);
      deepStrictEqual(output, { runId, reportsDir, generated: true });

      // Check that report files were created
      const reportFiles = await import("node:fs/promises").then(fs => fs.readdir(reportsDir));
      ok(reportFiles.some(f => f.endsWith(".md")), "Markdown report should be generated");
      ok(reportFiles.some(f => f.endsWith(".html")), "HTML report should be generated");
    });

    test("exits with error when run-id is missing", async () => {
      const prevExit = process.exit;
      process.exit = (code) => { throw new Error(`EXIT_${code}`); };
      try {
        await rejects(reportCommand({ "state-dir": stateDir, "reports-dir": reportsDir }), /EXIT_1/);
        ok(consoleErrors.some((line) => line.includes("Missing --run-id")));
      } finally {
        process.exit = prevExit;
      }
    });

    test("exits with error when state not found", async () => {
      const prevExit = process.exit;
      process.exit = (code) => { throw new Error(`EXIT_${code}`); };
      try {
        await rejects(reportCommand({ "run-id": "nonexistent", "state-dir": stateDir, "reports-dir": reportsDir }), /EXIT_1/);
        ok(consoleErrors.some((line) => line.includes("State not found for run nonexistent")));
      } finally {
        process.exit = prevExit;
      }
    });
  });
});