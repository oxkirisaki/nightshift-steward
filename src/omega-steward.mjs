import { agent, createOmega, OMEGA_HANDOFF_TOOL_NAME, defineWorkflow, AgentWorkflowRunner, ProviderRegistry, ToolRegistry, toolStep, inputStep, outputStep, tool, OmegaRuntime } from "@future-agi/omega-core";
import { createSonarClient } from "./sonar-client.mjs";
import { createOrResumeRun, claimNextTask, completeTask, finishRun, appendRunEvent, saveStateAtomic, readRunEvents } from "./state-store.mjs";
import { collectNimKeys, createNimProvider, selectKeyForRole, DEFAULT_NIM_MODEL, DEFAULT_NIM_BASE_URL } from "./models.mjs";
import { runTirionTask, resolveTirionBinary } from "./tirion-runner.mjs";
import { writeMorningReports, buildMorningReportMarkdown, buildMorningReportHtml, summarizeRunState } from "./morning-report.mjs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";

export const OMEGA_STORE_KEY = createHash("sha256").update("nightshift-steward-local-store").digest("hex");

export function loadNightShiftSecrets(secretsPath) {
  const defaultPath = join(homedir(), ".nightshift_secrets", "secrets.json");
  const resolvedPath = secretsPath || process.env.NIGHTSHIFT_SECRETS_FILE || defaultPath;
  
  if (!existsSync(resolvedPath)) {
    return {};
  }
  
  try {
    const content = readFileSync(resolvedPath, "utf8");
    return JSON.parse(content);
  } catch {
    return {};
  }
}

export function safeBranchName(key) {
  const sanitized = String(key)
    .replace(/[^a-zA-Z0-9-_]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase()
    .slice(0, 60);
  return `nightshift/fix-${sanitized}`;
}

export const SEVERITY_ORDER = { BLOCKER: 0, CRITICAL: 1, MAJOR: 2, MINOR: 3, INFO: 4 };

export function buildTasksFromSonarIssues(issues = []) {
  const byComponent = new Map();
  
  for (const issue of issues) {
    const component = issue.component?.replace(/^[^:]+:/, "") || "unknown";
    if (!byComponent.has(component)) {
      byComponent.set(component, []);
    }
    byComponent.get(component).push(issue);
  }
  
  const tasks = [];
  for (const [component, compIssues] of byComponent.entries()) {
    const sortedIssues = [...compIssues].sort((a, b) => 
      (SEVERITY_ORDER[a.severity] ?? 5) - (SEVERITY_ORDER[b.severity] ?? 5)
    );
    
    const primary = sortedIssues[0];
    tasks.push({
      key: primary.key,
      title: `Fix ${component}: ${primary.rule} (${primary.severity})`,
      rule: primary.rule,
      component,
      line: primary.line,
      message: primary.message,
      severity: primary.severity,
      issues: sortedIssues
    });
  }
  
  return tasks.sort((a, b) => 
    (SEVERITY_ORDER[a.severity] ?? 5) - (SEVERITY_ORDER[b.severity] ?? 5)
  );
}

class OfflineProvider {
  constructor() {
    this.id = "offline-scripted";
    this.supports = ["text"];
    this._executedAgents = new Set();
  }
  
  async generate(request) {
    const agentId = request.agent?.id;
    const messages = request.messages || [];
    const lastMessage = messages.at(-1);
    const toolAlreadyCalled = lastMessage?.role === "tool";
    
    // Helper to check if a specific tool was already called in the last message
    const lastToolCallName = lastMessage?.name || (lastMessage?.tool_calls?.[0]?.function?.name);
    
    // Track per-instance executed agent steps + respect toolChoice === "none"
    const isHandoffAgent = ["sonar-scout", "triage-planner", "tirion-surgeon", "gate-auditor"].includes(agentId);
    if (isHandoffAgent) {
      if (this._executedAgents.has(agentId) || request.toolChoice === "none") {
        return {
          content: JSON.stringify({ verdict: "ready_for_execution", completed: true }),
          toolCalls: []
        };
      }
      this._executedAgents.add(agentId);
    }
    
    if (agentId === "sonar-scout") {
      if (toolAlreadyCalled && lastToolCallName === "inspect_issue") {
        return {
          content: JSON.stringify({ analyzed: true, handoff: "triage-planner" }),
          toolCalls: []
        };
      }
      const toolCalls = [
        {
          id: `call_${Date.now()}_1`,
          name: "inspect_issue",
          arguments: {
            issueKey: request.input?.taskKey || "unknown",
            rule: request.input?.rule || "unknown",
            severity: request.input?.severity || "MAJOR",
            component: request.input?.component || "unknown",
            line: request.input?.line || 0,
            message: request.input?.message || ""
          }
        },
        {
          id: `call_${Date.now()}_2`,
          name: OMEGA_HANDOFF_TOOL_NAME,
          arguments: { agent: "triage-planner", reason: "Issue inspected, ready for triage planning" }
        }
      ];
      return { content: JSON.stringify({ done: false }), toolCalls };
    } else if (agentId === "triage-planner") {
      if (toolAlreadyCalled && lastToolCallName === "plan_fix") {
        return {
          content: JSON.stringify({ planned: true, handoff: "tirion-surgeon" }),
          toolCalls: []
        };
      }
      const toolCalls = [
        {
          id: `call_${Date.now()}_1`,
          name: "plan_fix",
          arguments: {
            strategy: "Minimal surgical fix targeting the specific rule violation.",
            steps: ["Locate exact line", "Apply fix", "Verify locally"],
            risk: "low"
          }
        },
        {
          id: `call_${Date.now()}_2`,
          name: OMEGA_HANDOFF_TOOL_NAME,
          arguments: { agent: "tirion-surgeon", reason: "Fix planned, ready for Tirion delegation" }
        }
      ];
      return { content: JSON.stringify({ done: false }), toolCalls };
    } else if (agentId === "tirion-surgeon") {
      if (toolAlreadyCalled && lastToolCallName === "prepare_tirion_prompt") {
        return {
          content: JSON.stringify({ prepared: true, handoff: "gate-auditor" }),
          toolCalls: []
        };
      }
      const toolCalls = [
        {
          id: `call_${Date.now()}_1`,
          name: "prepare_tirion_prompt",
          arguments: {
            prompt: "Apply the minimal fix for the identified issue. Run tests to verify.",
            contextFiles: ["src/example.mjs"],
            acceptanceCriteria: ["Tests pass", "Sonar Quality Gate OK"]
          }
        },
        {
          id: `call_${Date.now()}_2`,
          name: OMEGA_HANDOFF_TOOL_NAME,
          arguments: { agent: "gate-auditor", reason: "Tirion prompt prepared, ready for gate audit" }
        }
      ];
      return { content: JSON.stringify({ done: false }), toolCalls };
    } else if (agentId === "gate-auditor") {
      if (toolAlreadyCalled && lastToolCallName === "gate_audit") {
        return {
          content: JSON.stringify({ verdict: "ready_for_execution", criteria: ["tests", "sonar_gate"] }),
          toolCalls: []
        };
      }
      const toolCalls = [
        {
          id: `call_${Date.now()}_1`,
          name: "gate_audit",
          arguments: {
            criteria: ["All local tests pass", "SonarQube Quality Gate status is OK"],
            verdict: "ready_for_execution"
          }
        }
      ];
      return { content: JSON.stringify({ done: false }), toolCalls };
    }
    
    return { content: JSON.stringify({ done: true }), toolCalls: [] };
  }
}

export async function runOmegaTriage({ task, provider, offline = false, logEvent }) {
  let actualProvider = offline || !provider ? new OfflineProvider() : provider;
  
  const inspectIssueTool = tool({
    name: "inspect_issue",
    description: "Inspect SonarQube issue context and assess remediation approach",
    inputSchema: {
      type: "object",
      properties: {
        issueKey: { type: "string" },
        rule: { type: "string" },
        severity: { type: "string" },
        component: { type: "string" },
        line: { type: "number" },
        message: { type: "string" }
      },
      required: ["issueKey", "rule", "severity", "component"]
    },
    execute: async (args) => {
      if (logEvent) logEvent({ type: "omega_handoff", from: "sonar-scout", to: "triage-planner", tool: "inspect_issue", args });
      return { analyzed: true, args };
    }
  });
  
  const planFixTool = tool({
    name: "plan_fix",
    description: "Draft minimal surgical fix strategy for the issue",
    inputSchema: {
      type: "object",
      properties: {
        strategy: { type: "string" },
        steps: { type: "array", items: { type: "string" } },
        risk: { type: "string", enum: ["low", "medium", "high"] }
      },
      required: ["strategy", "steps", "risk"]
    },
    execute: async (args) => {
      if (logEvent) logEvent({ type: "omega_handoff", from: "triage-planner", to: "tirion-surgeon", tool: "plan_fix", args });
      return { planned: true, args };
    }
  });
  
  const prepareTirionPromptTool = tool({
    name: "prepare_tirion_prompt",
    description: "Prepare Tirion delegation context with prompt and acceptance criteria",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string" },
        contextFiles: { type: "array", items: { type: "string" } },
        acceptanceCriteria: { type: "array", items: { type: "string" } }
      },
      required: ["prompt", "contextFiles", "acceptanceCriteria"]
    },
    execute: async (args) => {
      if (logEvent) logEvent({ type: "omega_handoff", from: "tirion-surgeon", to: "gate-auditor", tool: "prepare_tirion_prompt", args });
      return { prepared: true, args };
    }
  });
  
  const gateAuditTool = tool({
    name: "gate_audit",
    description: "Specify required acceptance criteria for Quality Gate",
    inputSchema: {
      type: "object",
      properties: {
        criteria: { type: "array", items: { type: "string" } },
        verdict: { type: "string" }
      },
      required: ["criteria", "verdict"]
    },
    execute: async (args) => {
      if (logEvent) logEvent({ type: "omega_handoff", from: "gate-auditor", tool: "gate_audit", args });
      return { audited: true, args };
    }
  });
  
  const tools = [inspectIssueTool, planFixTool, prepareTirionPromptTool, gateAuditTool];
  
  const sonarScout = agent({
    id: "sonar-scout",
    instructions: "You are the Sonar Scout. Inspect the SonarQube issue context using the inspect_issue tool, then hand off to triage-planner.",
    model: actualProvider.id,
    tools: ["inspect_issue"],
    handoffs: ["triage-planner"],
    handoffPolicies: [{ toAgentId: "triage-planner", returnToSource: false, contextMode: "full" }]
  });
  
  const triagePlanner = agent({
    id: "triage-planner",
    instructions: "You are the Triage Planner. Draft a minimal surgical fix strategy using the plan_fix tool, then hand off to tirion-surgeon.",
    model: actualProvider.id,
    tools: ["plan_fix"],
    handoffs: ["tirion-surgeon"],
    handoffPolicies: [{ toAgentId: "tirion-surgeon", returnToSource: false, contextMode: "full" }]
  });
  
  const tirionSurgeon = agent({
    id: "tirion-surgeon",
    instructions: "You are the Tirion Surgeon. Prepare the Tirion delegation context using prepare_tirion_prompt tool, then hand off to gate-auditor.",
    model: actualProvider.id,
    tools: ["prepare_tirion_prompt"],
    handoffs: ["gate-auditor"],
    handoffPolicies: [{ toAgentId: "gate-auditor", returnToSource: false, contextMode: "full" }]
  });
  
  const gateAuditor = agent({
    id: "gate-auditor",
    instructions: "You are the Gate Auditor. Specify the required acceptance criteria (tests + Sonar Quality Gate OK) using the gate_audit tool.",
    model: actualProvider.id,
    tools: ["gate_audit"],
    handoffs: [],
    handoffPolicies: []
  });
  
  const taskInput = JSON.stringify({
    taskKey: task.key,
    rule: task.rule,
    severity: task.severity,
    component: task.component,
    line: task.line,
    message: task.message,
    issues: task.issues
  });
  
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const sonarScout = agent({
      id: "sonar-scout",
      instructions: "You are the Sonar Scout. Inspect the SonarQube issue context using the inspect_issue tool, then hand off to triage-planner.",
      model: actualProvider.id,
      tools: ["inspect_issue"],
      handoffs: ["triage-planner"],
      handoffPolicies: [{ toAgentId: "triage-planner", returnToSource: false, contextMode: "full" }]
    });
    
    const triagePlanner = agent({
      id: "triage-planner",
      instructions: "You are the Triage Planner. Draft a minimal surgical fix strategy using the plan_fix tool, then hand off to tirion-surgeon.",
      model: actualProvider.id,
      tools: ["plan_fix"],
      handoffs: ["tirion-surgeon"],
      handoffPolicies: [{ toAgentId: "tirion-surgeon", returnToSource: false, contextMode: "full" }]
    });
    
    const tirionSurgeon = agent({
      id: "tirion-surgeon",
      instructions: "You are the Tirion Surgeon. Prepare the Tirion delegation context using prepare_tirion_prompt tool, then hand off to gate-auditor.",
      model: actualProvider.id,
      tools: ["prepare_tirion_prompt"],
      handoffs: ["gate-auditor"],
      handoffPolicies: [{ toAgentId: "gate-auditor", returnToSource: false, contextMode: "full" }]
    });
    
    const gateAuditor = agent({
      id: "gate-auditor",
      instructions: "You are the Gate Auditor. Specify the required acceptance criteria (tests + Sonar Quality Gate OK) using the gate_audit tool.",
      model: actualProvider.id,
      tools: ["gate_audit"],
      handoffs: [],
      handoffPolicies: []
    });
    
    const agents = [sonarScout, triagePlanner, tirionSurgeon, gateAuditor];
    
    try {
      const omega = createOmega({
        providers: [actualProvider],
        tools,
        agents,
        streaming: "off",
        autoTracing: false
      });
      
      await omega.run("sonar-scout", taskInput, { maxHandoffs: 6 });
      return { completed: true };
    } catch (err) {
      lastError = err;
      if (attempt === 0 && !offline && provider) {
        if (logEvent) logEvent({ type: "omega_fallback", reason: err.message });
        actualProvider = new OfflineProvider();
      } else {
        throw err;
      }
    }
  }
  
  throw lastError;
}

export async function runCrashSafeTaskWorkflow({ task, stateDir, onCheckpoint, handlers, taskIndex = 0 }) {
  const branchName = safeBranchName(task.key);
  // Rotate providerProfile per task index
  const providerProfile = handlers.providerProfile || (taskIndex % 2 === 0 ? "nvidia" : "nvidia2");
  
  const prepareBranchTool = tool({
    name: "prepare_branch",
    description: "Create and checkout the fix branch",
    inputSchema: { type: "object", properties: {}, required: [] },
    execute: async () => {
      await handlers.gitCheckoutMain();
      await handlers.gitCreateBranch(branchName);
      await onCheckpoint?.({ superstep: "prepare_branch", branch: branchName });
      return { branch: branchName };
    }
  });
  
  const runTirionFixTool = tool({
    name: "run_tirion_fix",
    description: "Run Tirion to apply the fix",
    inputSchema: { type: "object", properties: {}, required: [] },
    execute: async () => {
      const promptText = [
        `Task: ${task.title}`, 
        `Component: ${task.component}`, 
        `Issues:`, 
        ...(task.issues?.map(i => `  - Rule: ${i.rule}, Line: ${i.line}, Message: ${i.message}`) || []), 
        ``, 
        `Instructions:`, 
        `1. Read the target file using read_slice with only the relative path key (task.component).`, 
        `2. Apply a clean, low-complexity fix without duplicating logic.`, 
        `3. Add or update unit tests covering the fix.`, 
        `4. Run npm test to confirm all tests pass.`, 
      ].join("\n");
      const result = await handlers.runTirionTask({
        repoRoot: handlers.repoRoot,
        stateDir,
        promptText,
        providerProfile,
        model: handlers.model || DEFAULT_NIM_MODEL
      });
      await onCheckpoint?.({ superstep: "run_tirion_fix", result });
      return { tirionResult: result };
    }
  });
  
  const runLocalTestsTool = tool({
    name: "run_local_tests",
    description: "Run local test suite",
    inputSchema: { type: "object", properties: {}, required: [] },
    execute: async () => {
      const testsOk = await handlers.runTests();
      await onCheckpoint?.({ superstep: "run_local_tests", testsOk });
      return { testsOk };
    }
  });
  
  const pushAndPollSonarTool = tool({
    name: "push_and_poll_sonar",
    description: "Push branch and poll SonarQube Quality Gate",
    inputSchema: { type: "object", properties: { branch: { type: "string" } }, required: ["branch"] },
    execute: async ({ branch }) => {
      await handlers.gitCommitAndPush(branch);
      const gateStatus = await handlers.pollSonarQualityGate(branch);
      await onCheckpoint?.({ superstep: "push_and_poll_sonar", gateStatus });
      return { gateStatus };
    }
  });
  
  const finalizeMergeTool = tool({
    name: "finalize_merge",
    description: "Merge to main if tests pass and Quality Gate OK, otherwise cleanup",
    inputSchema: { type: "object", properties: { branch: { type: "string" }, testsOk: { type: "boolean" }, gateStatus: { type: "string" } }, required: ["branch", "testsOk", "gateStatus"] },
    execute: async ({ branch, testsOk, gateStatus }) => {
      // Handle boolean coercion from template interpolation
      const testsOkBool = testsOk === true || testsOk === "true";
      if (testsOkBool && gateStatus === "OK") {
        await handlers.gitMergeToMain(branch);
        const commitSha = await handlers.gitGetLastCommitSha();
        await onCheckpoint?.({ superstep: "finalize_merge", merged: true, commitSha });
        return { merged: true, commitSha };
      } else {
        await handlers.gitCleanupBranch(branch);
        const reason = !testsOkBool ? "local_tests_failed" : `sonar_gate_${gateStatus}`;
        await onCheckpoint?.({ superstep: "finalize_merge", merged: false, reason });
        return { merged: false, reason, rejected: true };
      }
    }
  });
  
  const toolRegistry = new ToolRegistry();
  toolRegistry.register(prepareBranchTool);
  toolRegistry.register(runTirionFixTool);
  toolRegistry.register(runLocalTestsTool);
  toolRegistry.register(pushAndPollSonarTool);
  toolRegistry.register(finalizeMergeTool);
  
  const scriptedModel = new OfflineProvider();
  const providers = new ProviderRegistry().register(scriptedModel);
  
  const workflow = defineWorkflow({
    id: `nightshift-fix-${task.key}`,
    name: `Nightshift Fix ${task.key}`,
    steps: [
      inputStep(),
      toolStep("prepare_branch", "prepare_branch", { output: "prepare_branch" }),
      toolStep("run_tirion_fix", "run_tirion_fix", { inputFrom: "nodes.prepare_branch.content", output: "run_tirion_fix" }),
      toolStep("run_local_tests", "run_local_tests", { inputFrom: "nodes.run_tirion_fix.content", output: "run_local_tests" }),
      toolStep("push_and_poll_sonar", "push_and_poll_sonar", { inputFrom: "nodes.prepare_branch.content", output: "push_and_poll_sonar", arguments: { branch: "{{nodes.prepare_branch.content.branch}}" } }),
      toolStep("finalize_merge", "finalize_merge", { inputFrom: { branch: "nodes.prepare_branch.content.branch", testsOk: "nodes.run_local_tests.content.testsOk", gateStatus: "nodes.push_and_poll_sonar.content.gateStatus" }, output: "finalize_merge", arguments: { branch: "{{nodes.prepare_branch.content.branch}}", testsOk: "{{nodes.run_local_tests.content.testsOk}}", gateStatus: "{{nodes.push_and_poll_sonar.content.gateStatus}}" } }),
      outputStep("final", { inputFrom: "nodes.finalize_merge.content" })
    ]
  }).workflow;
  
  const runtime = new OmegaRuntime({ tools: toolRegistry, providers });
  const runner = new AgentWorkflowRunner({ runtime, onEvent: (event) => {
    if (event.type === "checkpointed" || event.type === "workflow.checkpointed") {
      onCheckpoint?.(event.checkpoint);
    }
  }});
  
  return runner.run(workflow, { input: { branch: branchName } });
}

export async function runNightShift(options = {}) {
  const {
    hours = 6.5,
    paceSec = 60,
    maxTasks = 50,
    stateDir = "state",
    reportsDir = "reports",
    secretsPath,
    offline = false,
    tasks: injectedTasks,
    extraTasks = [],
    dryRun = false,
    handlers = {},
    runId: providedRunId,
    sonarClient: injectedSonarClient
  } = options;
  
  // Ensure OMEGA_STORE_KEY is set before calling Omega runtime stores
  const storeKeyRegex = /^([0-9a-fA-F]{64}|[A-Za-z0-9+/]{43}=)$/;
  if (!process.env.OMEGA_STORE_KEY || !storeKeyRegex.test(process.env.OMEGA_STORE_KEY)) {
    process.env.OMEGA_STORE_KEY = OMEGA_STORE_KEY;
  }

  const secrets = loadNightShiftSecrets(secretsPath);
  for (const [key, value] of Object.entries(secrets)) {
    if (!process.env[key]) process.env[key] = value;
  }
  
  const projectKey = process.env.SONAR_PROJECT_KEY || process.env.SONAR_PROJECT || secrets.SONAR_PROJECT_KEY || secrets.SONAR_PROJECT;
  const organization = process.env.SONAR_ORG || secrets.SONAR_ORG;
  const sonarToken = process.env.SONAR_TOKEN || secrets.SONAR_TOKEN;
  
  // Build live NIM provider when not offline
  let liveProvider = null;
  if (!offline) {
    const nimKeys = collectNimKeys(process.env);
    if (nimKeys.length > 0) {
      const model = DEFAULT_NIM_MODEL;
      const baseUrl = DEFAULT_NIM_BASE_URL;
      // Use a role-appropriate key; fallback to first available
      const key = selectKeyForRole(nimKeys, 0) || selectKeyForRole(nimKeys, 1) || nimKeys[0];
      if (key) {
        liveProvider = createNimProvider({ apiKey: key, model, baseUrl });
      }
    }
  }
  
  let sonarClient = injectedSonarClient;
  let tasks = injectedTasks || [];
  
  if (!injectedTasks && projectKey && sonarToken && !sonarClient) {
    sonarClient = createSonarClient({ token: sonarToken, projectKey, organization });
    const issues = await sonarClient.fetchOpenIssues({ branch: "main", pageSize: 100 });
    tasks = buildTasksFromSonarIssues(issues);
  }
  
  // Append extraTasks whose key is not already present
  const existingKeys = new Set(tasks.map(t => t.key));
  for (const extraTask of extraTasks) {
    if (!existingKeys.has(extraTask.key)) {
      tasks.push(extraTask);
      existingKeys.add(extraTask.key);
    }
  }
  
  if (maxTasks && tasks.length > maxTasks) {
    tasks = tasks.slice(0, maxTasks);
  }
  
  const runId = providedRunId || `run-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const statePath = join(stateDir, `${runId}.json`);
  const runLogPath = join(stateDir, `${runId}.jsonl`);
  
  const { state, resumed } = createOrResumeRun({
    statePath,
    runLogPath,
    runId,
    targetHours: hours,
    tasks
  });
  
  const logEvent = (event) => appendRunEvent(runLogPath, event);
  
  // Track PR numbers per branch for this run
  const prByBranch = new Map();
  
  if (!resumed) {
    logEvent({ type: "run_started", runId, taskCount: tasks.length });
  } else {
    logEvent({ type: "run_resumed", runId });
  }
  
  let metricsBefore = null;
  if (sonarClient) {
    metricsBefore = await sonarClient.fetchMetrics({ branch: "main" });
    state.metricsBefore = metricsBefore;
    saveStateAtomic(statePath, state);
  }
  
  const deadline = Date.now() + hours * 60 * 60 * 1000;
  
  while (true) {
    if (Date.now() > deadline) {
      logEvent({ type: "run_finished", reason: "deadline_reached" });
      break;
    }
    
    const task = claimNextTask(statePath, runLogPath, state);
    if (!task) {
      logEvent({ type: "run_finished", reason: "no_pending_tasks" });
      break;
    }
    
    logEvent({ type: "task_claimed", taskKey: task.key });
    
    if (!dryRun) {
      // Wrap per-task execution in resilient try/catch so unexpected errors reject only that task
      let finalResult = { merged: false, reason: "unexpected_error" };
      let workflowResult = null;
      let prepareBranchStep = null;
      const taskIndex = state.tasks.findIndex(t => t.key === task.key);
      try {
        await runOmegaTriage({ task, provider: liveProvider, offline, logEvent });
        
        workflowResult = await runCrashSafeTaskWorkflow({
          task,
          stateDir,
          onCheckpoint: (checkpoint) => {
            logEvent({ type: "checkpoint", ...checkpoint });
            if (checkpoint.superstep === "run_local_tests") {
              logEvent({ type: "tests_checked", taskKey: task.key, testsOk: checkpoint.testsOk });
            }
            if (checkpoint.superstep === "push_and_poll_sonar") {
              logEvent({ type: "sonar_gate_checked", taskKey: task.key, gateStatus: checkpoint.gateStatus });
            }
            if (checkpoint.superstep === "finalize_merge") {
              if (checkpoint.merged) {
                logEvent({ type: "task_merged", taskKey: task.key, commitSha: checkpoint.commitSha });
              } else {
                logEvent({ type: "task_rejected", taskKey: task.key, reason: checkpoint.reason });
              }
            }
          },
          handlers: {
            repoRoot: process.cwd(),
            providerProfile: handlers.providerProfile || (taskIndex % 2 === 0 ? "nvidia" : "nvidia2"),
            model: handlers.model || "nvidia/nemotron-3-ultra-550b-a55b",
            gitCheckoutMain: handlers.gitCheckoutMain || (async () => { await execGit("reset", "--hard", "HEAD"); await execGit("checkout", "-f", "main"); }),
            gitCreateBranch: handlers.gitCreateBranch || (async (branch) => { await execGit("checkout", "-B", branch); }),
            gitCommitAndPush: handlers.gitCommitAndPush || (async (branch) => {
              await execGit("add", "-A");
              const { stdout: statusOut } = await execGit("status", "--porcelain");
              if (statusOut.trim().length > 0) {
                await execGit("commit", "-m", `nightshift: fix ${task.key}`);
                await execGit("push", "-u", "origin", branch);
              } else {
                // Nothing to commit, just push to ensure branch exists on remote
                await execGit("push", "-u", "origin", branch).catch(() => {});
              }
              // Only proceed with PR if there are commits on this branch vs main
              const { stdout: revCountOut } = await execGit("rev-list", "--count", "main..HEAD");
              const revCount = Number.parseInt(revCountOut.trim(), 10);
              if (revCount === 0) {
                logEvent({ type: "pr_skipped_empty", taskKey: task.key, branch });
                return;
              }
              // Check if PR already exists for this branch
              try {
                const { stdout: prViewOut } = await execGh("pr", "view", branch, "--json", "number,state");
                const prData = JSON.parse(prViewOut);
                if (prData.number && prData.state === "OPEN") {
                  prByBranch.set(branch, prData.number);
                  logEvent({ type: "pr_found", taskKey: task.key, branch, prNumber: prData.number });
                } else {
                  // PR is closed/merged or absent - create a fresh one
                  throw new Error("PR not open");
                }
              } catch {
                // No PR exists or not open, create one
                try {
                  const { stdout: prCreateOut } = await execGh("pr", "create", "--base", "main", "--head", branch, "--title", "nightshift: " + task.title, "--body", "Automated Night Shift remediation via Omega + Tirion for " + task.key);
                  const prMatch = prCreateOut.match(/\/pull\/(\d+)/);
                  const prNumber = prMatch?.[1];
                  if (prNumber) {
                    prByBranch.set(branch, Number.parseInt(prNumber, 10));
                    logEvent({ type: "pr_opened", taskKey: task.key, branch, prNumber: Number.parseInt(prNumber, 10) });
                  }
                } catch (createErr) {
                  logEvent({ type: "pr_create_failed", taskKey: task.key, branch, error: createErr.message });
                }
              }
            }),
            gitMergeToMain: handlers.gitMergeToMain || (async (branch) => {
              const prNum = prByBranch.get(branch);
              if (prNum) {
                await execGh("pr", "merge", String(prNum), "--merge", "--delete-branch");
              } else {
                await execGit("checkout", "main");
                await execGit("merge", "--no-ff", branch);
                await execGit("push", "origin", "main");
              }
              await execGit("checkout", "-f", "main");
              await execGit("pull", "--ff-only", "origin", "main");
            }),
            gitCleanupBranch: handlers.gitCleanupBranch || (async (branch) => {
              const prNum = prByBranch.get(branch);
              if (prNum) {
                await execGh("pr", "close", String(prNum), "--delete-branch").catch(() => {});
              }
              await execGit("checkout", "main").catch(() => {});
              await execGit("branch", "-D", branch).catch(() => {});
              await execGit("push", "origin", "--delete", branch).catch(() => {});
            }),
            gitGetLastCommitSha: handlers.gitGetLastCommitSha || (async () => { const { stdout } = await execGit("rev-parse", "HEAD"); return stdout.trim(); }),
            runTirionTask: handlers.runTirionTask || runTirionTask,
            runTests: handlers.runTests || (async () => {
              const { execSync } = await import("node:child_process");
              try {
                execSync("npm run test:coverage", { stdio: "inherit", timeout: 180000 });
                return true;
              } catch {
                return false;
              }
            }),
            pollSonarQualityGate: handlers.pollSonarQualityGate || (async (branch) => {
              if (!sonarClient) return "OK";
              const pullRequest = prByBranch.get(branch);
              // Retry loop: up to ~180s, 10s interval
              for (let attempt = 0; attempt < 18; attempt++) {
                try {
                  const gate = await sonarClient.fetchQualityGate(pullRequest ? { pullRequest } : { branch });
                  if (gate.status === "OK" || gate.status === "ERROR") {
                    return gate.status;
                  }
                } catch (err) {
                  // Swallow temporary errors (e.g., 404 while GitHub Actions is still scanning)
                  // and continue retrying until the poll window completes
                }
                if (attempt < 17) {
                  await new Promise(r => setTimeout(r, 10000));
                }
              }
              // Final attempt
              try {
                const gate = await sonarClient.fetchQualityGate(pullRequest ? { pullRequest } : { branch });
                return gate.status;
              } catch {
                return "ERROR";
              }
            })
          },
          taskIndex: state.tasks.findIndex(t => t.key === task.key)
        });
        
        // Fix workflowResult.steps lookup: inspect s.nodeId === "finalize_merge" and s.nodeId === "prepare_branch" (with s.name fallback)
        const finalizeStep = workflowResult.steps?.find(s => s.nodeId === "finalize_merge" || s.name === "finalize_merge");
        prepareBranchStep = workflowResult.steps?.find(s => s.nodeId === "prepare_branch" || s.name === "prepare_branch");
        const failedStep = workflowResult.steps?.find(s => s.status === "failed");
        
        // Explicitly check for workflow failure first to ensure error is never blank
        let reason;
        if (workflowResult.status === "failed" || (!workflowResult.output && !finalizeStep?.output?.content && !finalizeStep?.content)) {
          reason = failedStep?.error?.message || failedStep?.error || workflowResult?.error?.message || (typeof workflowResult?.error === "string" ? workflowResult.error : "workflow_step_failed");
          logEvent({ type: "task_error", taskKey: task.key, error: reason });
          finalResult = { merged: false, reason };
        } else {
          finalResult = workflowResult.output ?? finalizeStep?.output?.content ?? finalizeStep?.content ?? { merged: false, reason: failedStep?.error || workflowResult?.error?.message || (typeof workflowResult?.error === "string" ? workflowResult.error : "unknown") };
        }
        
      } catch (err) {
        logEvent({ type: "task_error", taskKey: task.key, error: err.message });
        finalResult = { merged: false, reason: err.message };
      }
      
      if (finalResult.merged) {
        const branchName = prepareBranchStep?.output?.content?.branch ?? prepareBranchStep?.content?.branch ?? safeBranchName(task.key);
        completeTask(statePath, runLogPath, state, task.key, { status: "merged", branch: branchName, commitSha: finalResult.commitSha, sonarStatus: "OK" });
      } else {
        completeTask(statePath, runLogPath, state, task.key, { status: "rejected", error: finalResult.reason });
      }
    } else {
      logEvent({ type: "dry_run_task", taskKey: task.key });
      completeTask(statePath, runLogPath, state, task.key, { status: "dry_run" });
    }
    
    await writeMorningReports({ state, events: readRunEvents(runLogPath), outDir: reportsDir });
    
    // Only sleep if there are more pending tasks and paceSec > 0
    const pendingTasks = state.tasks.filter(t => t.status === "pending");
    if (pendingTasks.length > 0 && paceSec > 0) {
      logEvent({ type: "pace_wait", taskKey: task.key, paceSec });
      await new Promise(r => setTimeout(r, paceSec * 1000));
    }
  }
  
  if (sonarClient) {
    const metricsAfter = await sonarClient.fetchMetrics({ branch: "main" });
    state.metricsAfter = metricsAfter;
    saveStateAtomic(statePath, state);
  }
  
  const events = readRunEvents(runLogPath);
  await writeMorningReports({ state, events, outDir: reportsDir });
  
  finishRun(statePath, runLogPath, state, "completed");
  
  logEvent({ type: "run_finished", runId, status: "completed" });
  
  return { runId, state, events };
}

async function execGit(...args) {
  const { spawn } = await import("node:child_process");
  const env = { ...process.env };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  return new Promise((resolve, reject) => {
    const proc = spawn("git", args, { stdio: "pipe", env });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", d => stdout += d);
    proc.stderr.on("data", d => stderr += d);
    proc.on("close", code => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`git ${args.join(" ")} failed: ${stderr}`));
    });
  });
}

async function execGh(...args) {
  const { spawn } = await import("node:child_process");
  const env = { ...process.env };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  return new Promise((resolve, reject) => {
    const proc = spawn("gh", args, { stdio: "pipe", env });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", d => stdout += d);
    proc.stderr.on("data", d => stderr += d);
    proc.on("close", code => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`gh ${args.join(" ")} failed: ${stderr}`));
    });
  });
}