import { loadNightShiftSecrets, runNightShift, buildTasksFromSonarIssues, OMEGA_STORE_KEY } from "./omega-steward.mjs";
import { createSonarClient } from "./sonar-client.mjs";
import { writeMorningReports } from "./morning-report.mjs";
import { readRunEvents, loadState } from "./state-store.mjs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function isMain() {
  const entryPath = process.argv[1];
  if (!entryPath) return false;
  return import.meta.url === pathToFileURL(resolve(entryPath)).href;
}

function parseCliArgs(args = process.argv.slice(2)) {
  const result = { command: null, flags: {} };
  let currentFlag = null;
  
  for (const arg of args) {
    if (arg.startsWith("--")) {
      currentFlag = arg.slice(2);
      result.flags[currentFlag] = true;
    } else if (currentFlag && result.flags[currentFlag] === true) {
      result.flags[currentFlag] = arg;
      currentFlag = null;
    } else if (!result.command && !arg.startsWith("-")) {
      result.command = arg;
    }
  }
  
  return result;
}

async function scanCommand(flags) {
  const secretsPath = flags.secrets;
  const branch = flags.branch || "main";
  
  const secrets = loadNightShiftSecrets(secretsPath);
  for (const [key, value] of Object.entries(secrets)) {
    if (!process.env[key]) process.env[key] = value;
  }
  
  const projectKey = process.env.SONAR_PROJECT_KEY || process.env.SONAR_PROJECT || secrets.SONAR_PROJECT_KEY || secrets.SONAR_PROJECT;
  const organization = process.env.SONAR_ORG || secrets.SONAR_ORG;
  const sonarToken = process.env.SONAR_TOKEN || secrets.SONAR_TOKEN;
  
  if (!process.env.OMEGA_STORE_KEY) {
    process.env.OMEGA_STORE_KEY = OMEGA_STORE_KEY;
  }
  
  if (!projectKey || !sonarToken) {
    console.error(JSON.stringify({ error: "Missing SONAR_PROJECT_KEY/SONAR_PROJECT or SONAR_TOKEN" }));
    process.exit(1);
  }
  
  const client = createSonarClient({ token: sonarToken, projectKey, organization });
  
  const [gate, metrics, issues] = await Promise.all([
    client.fetchQualityGate({ branch }),
    client.fetchMetrics({ branch }),
    client.fetchOpenIssues({ branch, pageSize: 20 })
  ]);
  
  const topIssues = issues.slice(0, 10).map(i => ({
    key: i.key,
    rule: i.rule,
    severity: i.severity,
    component: i.component,
    line: i.line,
    message: i.message
  }));
  
  console.log(JSON.stringify({
    qualityGate: { status: gate.status, passed: gate.passed },
    metrics,
    topIssues
  }, null, 2));
}

async function runCommand(flags) {
  const runId = flags["run-id"] || `run-${Date.now()}`;
  const hours = Number(flags.hours) || 6.5;
  const paceSec = flags["pace-sec"] !== undefined ? Number(flags["pace-sec"]) : 60;
  const maxTasks = flags["max-tasks"] ? Number(flags["max-tasks"]) : 50;
  const offline = flags.offline === true || flags.offline === "true";
  const dryRun = flags["dry-run"] === true || flags["dry-run"] === "true";
  const stateDir = flags["state-dir"] || "state";
  const reportsDir = flags["reports-dir"] || "reports";
  const secretsPath = flags.secrets;
  const backlogPath = flags.backlog;
  const targetRepo = flags.target ? resolve(flags.target) : undefined;
  
  const secrets = loadNightShiftSecrets(secretsPath);
  for (const [key, value] of Object.entries(secrets)) {
    if (!process.env[key]) process.env[key] = value;
  }
  
  let extraTasks = [];
  if (backlogPath) {
    const backlogContent = readFileSync(resolve(backlogPath), "utf8");
    extraTasks = JSON.parse(backlogContent);
    if (!Array.isArray(extraTasks)) {
      console.error(JSON.stringify({ error: "--backlog must point to a JSON array" }));
      process.exit(1);
    }
  }
  
  const result = await runNightShift({
    runId,
    hours,
    paceSec,
    maxTasks,
    stateDir,
    reportsDir,
    offline,
    dryRun,
    tasks: offline ? extraTasks : undefined,
    extraTasks: offline ? undefined : extraTasks,
    secretsPath,
    targetRepo
  });
  
  // Sanitize output: only include safe summary fields, not the full state/events
  // which may contain sensitive data (tokens, project keys, etc.)
  const allowedStatus = new Set(["completed", "running", "failed", "interrupted"]);
  const safeStatus = allowedStatus.has(result.state.status) ? result.state.status : "unknown";
  const safeRunId = String(result.runId).replace(/[^a-zA-Z0-9._-]/g, "");
  console.log(JSON.stringify({
    runId: safeRunId,
    status: safeStatus,
    tasksTotal: Number(result.state.tasks?.length ?? 0),
    tasksMerged: Number(result.state.tasks?.filter(t => t.status === "merged").length ?? 0),
    tasksRejected: Number(result.state.tasks?.filter(t => t.status === "rejected").length ?? 0),
    tasksPending: Number(result.state.tasks?.filter(t => t.status === "pending").length ?? 0)
  }));
}

async function reportCommand(flags) {
  const runId = flags["run-id"];
  const stateDir = flags["state-dir"] || "state";
  const reportsDir = flags["reports-dir"] || "reports";
  
  if (!runId) {
    console.error(JSON.stringify({ error: "Missing --run-id" }));
    process.exit(1);
  }
  
  const statePath = join(stateDir, `${runId}.json`);
  const runLogPath = join(stateDir, `${runId}.jsonl`);
  
  const state = loadState(statePath);
  if (!state) {
    console.error(JSON.stringify({ error: `State not found for run ${runId}` }));
    process.exit(1);
  }
  
  const events = readRunEvents(runLogPath);
  await writeMorningReports({ state, events, outDir: reportsDir });
  
  console.log(JSON.stringify({ runId, reportsDir, generated: true }, null, 2));
}

async function main() {
  const { command, flags } = parseCliArgs();
  
  switch (command) {
    case "scan":
      await scanCommand(flags);
      break;
    case "run":
      await runCommand(flags);
      break;
    case "report":
      await reportCommand(flags);
      break;
    default:
      console.error(JSON.stringify({ 
        error: "Unknown command", 
        usage: "nightshift-steward <scan|run|report> [flags]" 
      }));
      process.exit(1);
  }
}

if (isMain()) {
  main().catch(err => {
    console.error(JSON.stringify({ error: err.message }));
    process.exit(1);
  });
}

export { parseCliArgs, scanCommand, runCommand, reportCommand, isMain };