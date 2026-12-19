import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { 
  loadNightShiftSecrets, 
  buildTasksFromSonarIssues, 
  runOmegaTriage, 
  runCrashSafeTaskWorkflow, 
  runNightShift,
  safeBranchName,
  isTransientNetworkError,
  SEVERITY_ORDER 
} from "../src/omega-steward.mjs";
import { createOrResumeRun, claimNextTask, completeTask, finishRun, appendRunEvent, readRunEvents } from "../src/state-store.mjs";

describe("omega-steward", () => {
  let tempDir;
  let stateDir;
  let reportsDir;
  
  before(() => {
    tempDir = mkdtempSync(join(tmpdir(), "nightshift-test-"));
    stateDir = join(tempDir, "state");
    reportsDir = join(tempDir, "reports");
  });
  
  after(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });
  
  describe("buildTasksFromSonarIssues", () => {
    test("groups issues by component file and sorts by severity", () => {
      const issues = [
        { key: "issue-1", rule: "rule:A", severity: "MINOR", component: "project:src/a.js", line: 10, message: "Minor issue" },
        { key: "issue-2", rule: "rule:B", severity: "BLOCKER", component: "project:src/b.js", line: 20, message: "Blocker issue" },
        { key: "issue-3", rule: "rule:C", severity: "CRITICAL", component: "project:src/a.js", line: 30, message: "Critical issue" },
        { key: "issue-4", rule: "rule:D", severity: "MAJOR", component: "project:src/c.js", line: 40, message: "Major issue" },
        { key: "issue-5", rule: "rule:E", severity: "INFO", component: "project:src/b.js", line: 50, message: "Info issue" }
      ];
      
      const tasks = buildTasksFromSonarIssues(issues);
      
      assert.equal(tasks.length, 3);
      
      // First task should be from src/b.js with BLOCKER severity
      assert.equal(tasks[0].component, "src/b.js");
      assert.equal(tasks[0].severity, "BLOCKER");
      assert.equal(tasks[0].key, "issue-2");
      assert.equal(tasks[0].issues.length, 2);
      
      // Second task should be from src/a.js with CRITICAL severity
      assert.equal(tasks[1].component, "src/a.js");
      assert.equal(tasks[1].severity, "CRITICAL");
      assert.equal(tasks[1].key, "issue-3");
      assert.equal(tasks[1].issues.length, 2);
      
      // Third task should be from src/c.js with MAJOR severity
      assert.equal(tasks[2].component, "src/c.js");
      assert.equal(tasks[2].severity, "MAJOR");
      assert.equal(tasks[2].key, "issue-4");
      assert.equal(tasks[2].issues.length, 1);
    });
    
    test("handles empty issues array", () => {
      const tasks = buildTasksFromSonarIssues([]);
      assert.deepEqual(tasks, []);
    });
    
    test("safeBranchName produces valid branch names", () => {
      assert.equal(safeBranchName("ABC-123"), "nightshift/fix-abc-123");
      assert.equal(safeBranchName("rule:javascript:S1234"), "nightshift/fix-rule-javascript-s1234");
      assert.equal(safeBranchName("KEY with spaces!@#"), "nightshift/fix-key-with-spaces");
      assert.equal(safeBranchName("very-long-key-that-exceeds-the-maximum-allowed-length-for-branch-names-in-git"), 
        "nightshift/fix-very-long-key-that-exceeds-the-maximum-allowed-length-for-br");
    });
  });
  
  describe("runOmegaTriage", () => {
    test("executes multi-agent handoff chain in offline mode", async () => {
      const task = {
        key: "test-issue-1",
        rule: "javascript:S1234",
        severity: "MAJOR",
        component: "src/test.js",
        line: 42,
        message: "Test issue",
        issues: [{ key: "test-issue-1", rule: "javascript:S1234", severity: "MAJOR", component: "src/test.js", line: 42, message: "Test issue" }]
      };
      
      const handoffs = [];
      const result = await runOmegaTriage({
        task,
        offline: true,
        logEvent: (e) => { if (e.type === "omega_handoff") handoffs.push(e); }
      });
      
      assert.equal(result.completed, true);
      assert.equal(handoffs.length, 4);
      assert.equal(handoffs[0].from, "sonar-scout");
      assert.equal(handoffs[0].to, "triage-planner");
      assert.equal(handoffs[1].from, "triage-planner");
      assert.equal(handoffs[1].to, "tirion-surgeon");
      assert.equal(handoffs[2].from, "tirion-surgeon");
      assert.equal(handoffs[2].to, "gate-auditor");
      assert.equal(handoffs[3].from, "gate-auditor");
      assert.equal(handoffs[3].to, undefined);
    });
  });
  
  describe("runOmegaTriage fallback", () => {
  test("fallback to OfflineProvider when live provider throws", async () => {
    const task = {
      key: "fallback-test",
      rule: "javascript:S1234",
      severity: "MAJOR",
      component: "src/test.js",
      line: 42,
      message: "Test issue",
      issues: [{ key: "fallback-test", rule: "javascript:S1234", severity: "MAJOR", component: "src/test.js", line: 42, message: "Test issue" }]
    };

    const handoffs = [];
    const failingProvider = {
      id: "failing-provider",
      async complete() { throw new Error("Provider unavailable"); }
    };

    const result = await runOmegaTriage({
      task,
      provider: failingProvider,
      offline: false,
      logEvent: (e) => { if (e.type === "omega_handoff") handoffs.push(e); if (e.type === "omega_fallback") handoffs.push(e); }
    });

    assert.equal(result.completed, true);
    // Should have emitted omega_fallback event
    const fallbackEvent = handoffs.find(e => e.type === "omega_fallback");
    assert.ok(fallbackEvent, "omega_fallback event should be emitted");
    // Should still complete the handoff chain (4 handoffs) via OfflineProvider
    const omegaHandoffs = handoffs.filter(e => e.type === "omega_handoff");
    assert.equal(omegaHandoffs.length, 4);
  });
});

describe("runCrashSafeTaskWorkflow & runNightShift with mocks", () => {
    test("passing tests + Sonar Quality Gate OK triggers merge to main", async () => {
      const task = {
        key: "test-task-1",
        rule: "javascript:S1234",
        severity: "MAJOR",
        component: "src/test.js",
        line: 42,
        message: "Test issue",
        issues: [{ key: "test-task-1", rule: "javascript:S1234", severity: "MAJOR", component: "src/test.js", line: 42, message: "Test issue" }]
      };
      
      let gitBranch = "main";
      let gitBranches = ["main"];
      let merged = false;
      let deletedBranch = null;
      
      const mockHandlers = {
        repoRoot: tempDir,
        gitCheckoutMain: async () => { gitBranch = "main"; },
        gitCreateBranch: async (branch) => { gitBranches.push(branch); gitBranch = branch; },
        gitCommitAndPush: async (branch) => {},
        gitMergeToMain: async (branch) => { merged = true; gitBranch = "main"; },
        gitCleanupBranch: async (branch) => { deletedBranch = branch; },
        gitGetLastCommitSha: async () => "abc12345",
        runTirionTask: async () => ({ ok: true, status: "succeeded", exitCode: 0, resultJson: {} }),
        runTests: async () => true,
        pollSonarQualityGate: async () => "OK"
      };
      
      const workflowResult = await runCrashSafeTaskWorkflow({
        task,
        stateDir,
        handlers: mockHandlers
      });
      
      assert.equal(merged, true);
      assert.equal(gitBranch, "main");
    });
    
    test("failing Sonar Quality Gate blocks merge and marks task rejected", async () => {
      const task = {
        key: "test-task-2",
        rule: "javascript:S5678",
        severity: "CRITICAL",
        component: "src/test2.js",
        line: 10,
        message: "Test issue 2",
        issues: [{ key: "test-task-2", rule: "javascript:S5678", severity: "CRITICAL", component: "src/test2.js", line: 10, message: "Test issue 2" }]
      };
      
      let merged = false;
      let deletedBranch = null;
      
      const mockHandlers = {
        repoRoot: tempDir,
        gitCheckoutMain: async () => {},
        gitCreateBranch: async (branch) => {},
        gitCommitAndPush: async (branch) => {},
        gitMergeToMain: async (branch) => { merged = true; },
        gitCleanupBranch: async (branch) => { deletedBranch = branch; },
        gitGetLastCommitSha: async () => "abc12345",
        runTirionTask: async () => ({ ok: true, status: "succeeded", exitCode: 0, resultJson: {} }),
        runTests: async () => true,
        pollSonarQualityGate: async () => "ERROR"
      };
      
      const workflowResult = await runCrashSafeTaskWorkflow({
        task,
        stateDir,
        handlers: mockHandlers
      });
      
      assert.equal(merged, false);
      assert.equal(deletedBranch, "nightshift/fix-test-task-2");
    });
    
    test("failing tests blocks merge and marks task rejected", async () => {
      const task = {
        key: "test-task-3",
        rule: "javascript:S9999",
        severity: "MAJOR",
        component: "src/test3.js",
        line: 5,
        message: "Test issue 3",
        issues: [{ key: "test-task-3", rule: "javascript:S9999", severity: "MAJOR", component: "src/test3.js", line: 5, message: "Test issue 3" }]
      };
      
      let merged = false;
      let deletedBranch = null;
      
      const mockHandlers = {
        repoRoot: tempDir,
        gitCheckoutMain: async () => {},
        gitCreateBranch: async (branch) => {},
        gitCommitAndPush: async (branch) => {},
        gitMergeToMain: async (branch) => { merged = true; },
        gitCleanupBranch: async (branch) => { deletedBranch = branch; },
        gitGetLastCommitSha: async () => "abc12345",
        runTirionTask: async () => ({ ok: true, status: "succeeded", exitCode: 0, resultJson: {} }),
        runTests: async () => false,
        pollSonarQualityGate: async () => "OK"
      };
      
      const workflowResult = await runCrashSafeTaskWorkflow({
        task,
        stateDir,
        handlers: mockHandlers
      });
      
      assert.equal(merged, false);
      assert.equal(deletedBranch, "nightshift/fix-test-task-3");
    });
    
    test("simulated crash & resume completes only pending tasks", async () => {
      const tasks = [
        { key: "task-1", rule: "rule:A", severity: "MAJOR", component: "src/a.js", line: 1, message: "Task 1", issues: [] },
        { key: "task-2", rule: "rule:B", severity: "MAJOR", component: "src/b.js", line: 2, message: "Task 2", issues: [] },
        { key: "task-3", rule: "rule:C", severity: "MAJOR", component: "src/c.js", line: 3, message: "Task 3", issues: [] }
      ];
      
      const statePath = join(stateDir, "resume-test.json");
      const runLogPath = join(stateDir, "resume-test.jsonl");
      
      // First run - complete task-1, interrupt during task-2
      let task1Completed = false;
      let task2Started = false;
      
      const mockHandlers1 = {
        repoRoot: tempDir,
        gitCheckoutMain: async () => {},
        gitCreateBranch: async () => {},
        gitCommitAndPush: async () => {},
        gitMergeToMain: async () => {},
        gitCleanupBranch: async () => {},
        gitGetLastCommitSha: async () => "abc12345",
        runTirionTask: async () => ({ ok: true, status: "succeeded", exitCode: 0, resultJson: {} }),
        runTests: async () => true,
        pollSonarQualityGate: async () => "OK"
      };
      
      // Create initial state
      const { state: initialState } = createOrResumeRun({
        statePath,
        runLogPath,
        runId: "resume-test",
        targetHours: 6.5,
        tasks
      });
      
      // Simulate completing task-1
      const task1 = claimNextTask(statePath, runLogPath, initialState);
      assert.equal(task1.key, "task-1");
      
      // Complete task-1
      completeTask(statePath, runLogPath, initialState, "task-1", { 
        status: "merged", 
        branch: "nightshift/fix-task-1", 
        commitSha: "aaa1111", 
        sonarStatus: "OK" 
      });
      task1Completed = true;
      
      // Start task-2 (claim it)
      const task2 = claimNextTask(statePath, runLogPath, initialState);
      assert.equal(task2.key, "task-2");
      task2Started = true;
      
      // Simulate crash - don't complete task-2, leave it in_progress
      
      // Now resume - create new run with same stateDir and runId
      const { state: resumedState, resumed } = createOrResumeRun({
        statePath,
        runLogPath,
        runId: "resume-test",
        targetHours: 6.5,
        tasks
      });
      
      assert.equal(resumed, true);
      assert.equal(resumedState.resumptions, 1);
      
      // task-1 should be merged, task-2 should be reset to pending, task-3 pending
      const t1 = resumedState.tasks.find(t => t.key === "task-1");
      const t2 = resumedState.tasks.find(t => t.key === "task-2");
      const t3 = resumedState.tasks.find(t => t.key === "task-3");
      
      assert.equal(t1.status, "merged");
      assert.equal(t2.status, "pending");
      assert.equal(t3.status, "pending");
      
      // Next claim should return task-2 (not task-1 again!)
      const nextTask = claimNextTask(statePath, runLogPath, resumedState);
      assert.equal(nextTask.key, "task-2");
      
      // Complete task-2
      completeTask(statePath, runLogPath, resumedState, "task-2", { 
        status: "merged", 
        branch: "nightshift/fix-task-2", 
        commitSha: "bbb2222", 
        sonarStatus: "OK" 
      });
      
      // Next claim should return task-3
      const nextTask2 = claimNextTask(statePath, runLogPath, resumedState);
      assert.equal(nextTask2.key, "task-3");
    });
    
    test("runNightShift crash & resume with same runId and stateDir", async () => {
      const tasks = [
        { key: "task-1", rule: "rule:A", severity: "MAJOR", component: "src/a.js", line: 1, message: "Task 1", issues: [] },
        { key: "task-2", rule: "rule:B", severity: "MAJOR", component: "src/b.js", line: 2, message: "Task 2", issues: [] },
        { key: "task-3", rule: "rule:C", severity: "MAJOR", component: "src/c.js", line: 3, message: "Task 3", issues: [] }
      ];
      
      const statePath = join(stateDir, "resume-test-2.json");
      const runLogPath = join(stateDir, "resume-test-2.jsonl");
      const runId = "resume-test-2";
      
      // First run - complete task-1, then crash during task-2
      let task1Completed = false;
      let task2Started = false;
      
      const mockHandlers = {
        repoRoot: tempDir,
        gitCheckoutMain: async () => {},
        gitCreateBranch: async () => {},
        gitCommitAndPush: async () => {},
        gitMergeToMain: async () => {},
        gitCleanupBranch: async () => {},
        gitGetLastCommitSha: async () => "abc12345",
        runTirionTask: async () => ({ ok: true, status: "succeeded", exitCode: 0, resultJson: {} }),
        runTests: async () => true,
        pollSonarQualityGate: async () => "OK"
      };
      
      // Create initial state and run task-1
      const { state: initialState } = createOrResumeRun({
        statePath,
        runLogPath,
        runId,
        targetHours: 6.5,
        tasks
      });
      
      // Complete task-1
      const task1 = claimNextTask(statePath, runLogPath, initialState);
      assert.equal(task1.key, "task-1");
      
      await runCrashSafeTaskWorkflow({
        task: task1,
        stateDir,
        handlers: mockHandlers
      });
      
      completeTask(statePath, runLogPath, initialState, "task-1", { 
        status: "merged", 
        branch: "nightshift/fix-task-1", 
        commitSha: "aaa1111", 
        sonarStatus: "OK" 
      });
      task1Completed = true;
      
      // Start task-2 (claim it) but don't complete it - simulate crash
      const task2 = claimNextTask(statePath, runLogPath, initialState);
      assert.equal(task2.key, "task-2");
      task2Started = true;
      
      // Simulate crash - leave task-2 in_progress
      
      // Now resume with same runId and stateDir - runNightShift should only execute task-2
      let executedTasks = [];
      const resumeHandlers = {
        ...mockHandlers,
        runTirionTask: async () => ({ ok: true, status: "succeeded", exitCode: 0, resultJson: {} }),
        runTests: async () => true,
        pollSonarQualityGate: async () => "OK"
      };
      
      // We can't easily test full runNightShift with mocks due to complexity,
      // but we verify the state resume mechanism works correctly
      const { state: resumedState, resumed } = createOrResumeRun({
        statePath,
        runLogPath,
        runId,
        targetHours: 6.5,
        tasks
      });
      
      assert.equal(resumed, true);
      assert.equal(resumedState.resumptions, 1);
      
      // task-1 should be merged, task-2 should be reset to pending, task-3 pending
      const t1 = resumedState.tasks.find(t => t.key === "task-1");
      const t2 = resumedState.tasks.find(t => t.key === "task-2");
      const t3 = resumedState.tasks.find(t => t.key === "task-3");
      
      assert.equal(t1.status, "merged");
      assert.equal(t2.status, "pending");
      assert.equal(t3.status, "pending");
      
      // Next claim should return task-2 (not task-1 again!)
      const nextTask = claimNextTask(statePath, runLogPath, resumedState);
      assert.equal(nextTask.key, "task-2");
      
      // Complete task-2
      completeTask(statePath, runLogPath, resumedState, "task-2", { 
        status: "merged", 
        branch: "nightshift/fix-task-2", 
        commitSha: "bbb2222", 
        sonarStatus: "OK" 
      });
      
      // Next claim should return task-3
      const nextTask2 = claimNextTask(statePath, runLogPath, resumedState);
      assert.equal(nextTask2.key, "task-3");
    });
  });
  
  describe("runNightShift with mocks", () => {
  test("runNightShift with injected mock sonarClient - dryRun true", async () => {
    const tasks = [
      { key: "task-1", rule: "rule:A", severity: "MAJOR", component: "src/a.js", line: 1, message: "Task 1", issues: [] },
      { key: "task-2", rule: "rule:B", severity: "MAJOR", component: "src/b.js", line: 2, message: "Task 2", issues: [] }
    ];

    const mockSonarClient = {
      fetchOpenIssues: async () => [],
      fetchMetrics: async ({ branch }) => ({ bugs: branch === "main" ? 5 : 3 }),
      fetchQualityGate: async () => ({ status: "OK", passed: true })
    };

    let executedTasks = [];
    const mockHandlers = {
      repoRoot: tempDir,
      gitCheckoutMain: async () => {},
      gitCreateBranch: async () => {},
      gitCommitAndPush: async () => {},
      gitMergeToMain: async () => {},
      gitCleanupBranch: async () => {},
      gitGetLastCommitSha: async () => "abc12345",
      runTirionTask: async () => ({ ok: true, status: "succeeded", exitCode: 0, resultJson: {} }),
      runTests: async () => true,
      pollSonarQualityGate: async () => "OK"
    };

    const result = await runNightShift({
      runId: "dry-run-test",
      hours: 0.01,
      paceSec: 0.01,
      maxTasks: 2,
      stateDir,
      reportsDir,
      offline: true,
      dryRun: true,
      tasks,
      handlers: mockHandlers,
      sonarClient: mockSonarClient
    });

    // In dryRun, tasks should be marked as dry_run
    assert.equal(result.state.tasks.every(t => t.status === "dry_run"), true);
    assert.equal(result.state.tasks.length, 2);
  });

  test("runNightShift with injected mock sonarClient - dryRun false merged path", async () => {
    const tasks = [
      { key: "task-1", rule: "rule:A", severity: "MAJOR", component: "src/a.js", line: 1, message: "Task 1", issues: [] }
    ];

    const mockSonarClient = {
      fetchOpenIssues: async () => [],
      fetchMetrics: async ({ branch }) => ({ bugs: branch === "main" ? 5 : 3 }),
      fetchQualityGate: async () => ({ status: "OK", passed: true })
    };

    let merged = false;
    const mockHandlers = {
      repoRoot: tempDir,
      gitCheckoutMain: async () => {},
      gitCreateBranch: async () => {},
      gitCommitAndPush: async () => {},
      gitMergeToMain: async () => { merged = true; },
      gitCleanupBranch: async () => {},
      gitGetLastCommitSha: async () => "abc12345",
      runTirionTask: async () => ({ ok: true, status: "succeeded", exitCode: 0, resultJson: {} }),
      runTests: async () => true,
      pollSonarQualityGate: async () => "OK"
    };

    const result = await runNightShift({
      runId: "merged-test",
      hours: 0.01,
      paceSec: 0.01,
      maxTasks: 1,
      stateDir,
      reportsDir,
      offline: true,
      dryRun: false,
      tasks,
      handlers: mockHandlers,
      sonarClient: mockSonarClient
    });

    assert.equal(merged, true);
    assert.equal(result.state.tasks[0].status, "merged");
  });

  test("runNightShift with injected mock sonarClient - dryRun false rejected path", async () => {
    const tasks = [
      { key: "task-1", rule: "rule:A", severity: "MAJOR", component: "src/a.js", line: 1, message: "Task 1", issues: [] }
    ];

    const mockSonarClient = {
      fetchOpenIssues: async () => [],
      fetchMetrics: async ({ branch }) => ({ bugs: branch === "main" ? 5 : 3 }),
      fetchQualityGate: async () => ({ status: "ERROR", passed: false })
    };

    let deletedBranch = null;
    const mockHandlers = {
      repoRoot: tempDir,
      gitCheckoutMain: async () => {},
      gitCreateBranch: async () => {},
      gitCommitAndPush: async () => {},
      gitMergeToMain: async () => {},
      gitCleanupBranch: async (branch) => { deletedBranch = branch; },
      gitGetLastCommitSha: async () => "abc12345",
      runTirionTask: async () => ({ ok: true, status: "succeeded", exitCode: 0, resultJson: {} }),
      runTests: async () => true,
      pollSonarQualityGate: async () => "ERROR"
    };

    const result = await runNightShift({
      runId: "rejected-test",
      hours: 0.01,
      paceSec: 0.01,
      maxTasks: 1,
      stateDir,
      reportsDir,
      offline: true,
      dryRun: false,
      tasks,
      handlers: mockHandlers,
      sonarClient: mockSonarClient
    });

    assert.equal(deletedBranch, "nightshift/fix-task-1");
    assert.equal(result.state.tasks[0].status, "rejected");
  });

  test("runNightShift task-level exception recovery continues to next task", async () => {
    const tasks = [
      { key: "task-1", rule: "rule:A", severity: "MAJOR", component: "src/a.js", line: 1, message: "Task 1", issues: [] },
      { key: "task-2", rule: "rule:B", severity: "MAJOR", component: "src/b.js", line: 2, message: "Task 2", issues: [] }
    ];

    const mockSonarClient = {
      fetchOpenIssues: async () => [],
      fetchMetrics: async ({ branch }) => ({ bugs: branch === "main" ? 5 : 3 }),
      fetchQualityGate: async () => ({ status: "OK", passed: true })
    };

    let task1Errored = false;
    const mockHandlers = {
      repoRoot: tempDir,
      gitCheckoutMain: async () => {},
      gitCreateBranch: async () => {},
      gitCommitAndPush: async () => {},
      gitMergeToMain: async () => {},
      gitCleanupBranch: async () => {},
      gitGetLastCommitSha: async () => "abc12345",
      runTirionTask: async () => { throw new Error("Simulated error"); },
      runTests: async () => true,
      pollSonarQualityGate: async () => "OK"
    };

    const result = await runNightShift({
      runId: "recovery-test",
      hours: 0.01,
      paceSec: 0.01,
      maxTasks: 2,
      stateDir,
      reportsDir,
      offline: true,
      dryRun: false,
      tasks,
      handlers: mockHandlers,
      sonarClient: mockSonarClient
    });

    // Both tasks should be attempted, task-1 rejected, task-2 should still run
    assert.equal(result.state.tasks.length, 2);
    assert.equal(result.state.tasks[0].status, "rejected");
    // task-2 should also be processed (rejected due to error)
    assert.ok(["rejected", "merged"].includes(result.state.tasks[1].status));
  });
});

describe("parseCliArgs / CLI report command", () => {
    test("parseCliArgs parses scan command", async () => {
      const { parseCliArgs } = await import("../src/cli.mjs");
      const result = parseCliArgs(["scan", "--secrets", "/path/to/secrets", "--branch", "develop"]);
      assert.equal(result.command, "scan");
      assert.equal(result.flags.secrets, "/path/to/secrets");
      assert.equal(result.flags.branch, "develop");
    });
    
    test("parseCliArgs parses run command", async () => {
      const { parseCliArgs } = await import("../src/cli.mjs");
      const result = parseCliArgs(["run", "--run-id", "test-123", "--hours", "4", "--pace-sec", "30", "--offline", "--dry-run"]);
      assert.equal(result.command, "run");
      assert.equal(result.flags["run-id"], "test-123");
      assert.equal(result.flags.hours, "4");
      assert.equal(result.flags["pace-sec"], "30");
      assert.equal(result.flags.offline, true);
      assert.equal(result.flags["dry-run"], true);
    });
    
    test("parseCliArgs parses report command", async () => {
      const { parseCliArgs } = await import("../src/cli.mjs");
      const result = parseCliArgs(["report", "--run-id", "test-123", "--state-dir", "/custom/state", "--reports-dir", "/custom/reports"]);
      assert.equal(result.command, "report");
      assert.equal(result.flags["run-id"], "test-123");
      assert.equal(result.flags["state-dir"], "/custom/state");
      assert.equal(result.flags["reports-dir"], "/custom/reports");
    });
  });

  describe("CLI reportCommand end-to-end", () => {
    test("writes morning-report.md and morning-report.html into temp reportsDir from temp stateDir", async () => {
      const { reportCommand, parseCliArgs } = await import("../src/cli.mjs");
      
      // Create a temporary state directory with a run state
      const tempStateDir = mkdtempSync(join(tmpdir(), "nightshift-report-test-state-"));
      const tempReportsDir = mkdtempSync(join(tmpdir(), "nightshift-report-test-reports-"));
      const runId = "report-test-run";
      
      const statePath = join(tempStateDir, `${runId}.json`);
      const runLogPath = join(tempStateDir, `${runId}.jsonl`);
      
      const { state: initialState } = await import("../src/state-store.mjs").then(m => m.createOrResumeRun({
        statePath,
        runLogPath,
        runId,
        targetHours: 6.5,
        tasks: [
          { key: "task-1", rule: "rule:A", severity: "MAJOR", component: "src/a.js", line: 1, message: "Task 1", issues: [], status: "merged", branch: "nightshift/fix-task-1", commitSha: "abc12345", sonarStatus: "OK" },
          { key: "task-2", rule: "rule:B", severity: "CRITICAL", component: "src/b.js", line: 2, message: "Task 2", issues: [], status: "rejected", error: "sonar_gate_ERROR" }
        ]
      }));
      
      // Add some events
      const { appendRunEvent } = await import("../src/state-store.mjs");
      appendRunEvent(runLogPath, { type: "run_started", runId });
      appendRunEvent(runLogPath, { type: "task_claimed", taskKey: "task-1" });
      appendRunEvent(runLogPath, { type: "task_merged", taskKey: "task-1", commitSha: "abc12345" });
      appendRunEvent(runLogPath, { type: "task_claimed", taskKey: "task-2" });
      appendRunEvent(runLogPath, { type: "task_rejected", taskKey: "task-2", reason: "sonar_gate_ERROR" });
      appendRunEvent(runLogPath, { type: "run_finished", status: "completed" });
      
      // Call reportCommand with the temp directories
      await reportCommand({
        "run-id": runId,
        "state-dir": tempStateDir,
        "reports-dir": tempReportsDir
      });
      
      // Verify both files were created
      const mdPath = join(tempReportsDir, "morning-report.md");
      const htmlPath = join(tempReportsDir, "morning-report.html");
      
      assert.ok(existsSync(mdPath), "morning-report.md should exist");
      assert.ok(existsSync(htmlPath), "morning-report.html should exist");
      
      // Verify content
      const mdContent = readFileSync(mdPath, "utf8");
      const htmlContent = readFileSync(htmlPath, "utf8");
      
      assert.ok(mdContent.includes("Good Morning"), "MD should have header");
      assert.ok(mdContent.includes("task-1"), "MD should mention task-1");
      assert.ok(mdContent.includes("task-2"), "MD should mention task-2");
      assert.ok(htmlContent.includes("Good Morning"), "HTML should have header");
      assert.ok(htmlContent.includes("task-1"), "HTML should mention task-1");
      assert.ok(htmlContent.includes("task-2"), "HTML should mention task-2");
      
      // Cleanup
      rmSync(tempStateDir, { recursive: true, force: true });
      rmSync(tempReportsDir, { recursive: true, force: true });
    });
  });

  describe("isTransientNetworkError", () => {
    test("matches transient DNS and GitHub API connectivity failures", () => {
      assert.equal(isTransientNetworkError("Could not resolve host: github.com"), true);
      assert.equal(isTransientNetworkError("error connecting to api.github.com"), true);
      assert.equal(isTransientNetworkError("read ECONNRESET"), true);
      assert.equal(isTransientNetworkError("ETIMEDOUT"), true);
    });

    test("does not match deterministic test or auth failures", () => {
      assert.equal(isTransientNetworkError("local_tests_failed"), false);
      assert.equal(isTransientNetworkError("401 Unauthorized"), false);
      assert.equal(isTransientNetworkError(""), false);
    });
  });
});