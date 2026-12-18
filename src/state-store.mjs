import { mkdirSync, existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";

const pid = process.pid;

export function ensureDir(dirPath) {
  mkdirSync(dirPath, { recursive: true });
}

export function appendRunEvent(runLogPath, event) {
  ensureDir(dirname(runLogPath));
  const line = JSON.stringify({ ts: new Date().toISOString(), ...event }) + "\n";
  writeFileSync(runLogPath, line, { flag: "a" });
}

export function readRunEvents(runLogPath) {
  if (!existsSync(runLogPath)) return [];
  const text = readFileSync(runLogPath, "utf8");
  return text
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

export function loadState(statePath) {
  if (!existsSync(statePath)) return null;
  return JSON.parse(readFileSync(statePath, "utf8"));
}

export function saveStateAtomic(statePath, state) {
  ensureDir(dirname(statePath));
  const tmpPath = `${statePath}.tmp.${pid}`;
  writeFileSync(tmpPath, JSON.stringify(state));
  renameSync(tmpPath, statePath);
}

export function createOrResumeRun({ statePath, runLogPath, runId, targetHours = 6.5, tasks = [] }) {
  const existing = loadState(statePath);
  if (existing && existing.status !== "completed") {
    existing.resumptions = (existing.resumptions ?? 0) + 1;
    for (const task of existing.tasks ?? []) {
      if (task.status === "in_progress") {
        task.status = "pending";
      }
    }
    existing.updatedAt = new Date().toISOString();
    appendRunEvent(runLogPath, { type: "run_resumed", runId });
    saveStateAtomic(statePath, existing);
    return { state: existing, resumed: true };
  }

  const state = {
    runId,
    status: "running",
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    targetHours,
    resumptions: 0,
    tasks: tasks.map((t) => ({ ...t, status: t.status ?? "pending", attempts: t.attempts ?? 0 })),
    metricsBefore: null,
    metricsAfter: null,
    history: [],
  };
  appendRunEvent(runLogPath, { type: "run_started", runId });
  saveStateAtomic(statePath, state);
  return { state, resumed: false };
}

export function claimNextTask(statePath, runLogPath, state) {
  const task = state.tasks.find((t) => t.status === "pending");
  if (!task) return null;
  task.status = "in_progress";
  task.attempts = (task.attempts ?? 0) + 1;
  const now = new Date().toISOString();
  state.updatedAt = now;
  saveStateAtomic(statePath, state);
  appendRunEvent(runLogPath, { type: "task_claimed", taskKey: task.key });
  return task;
}

export function completeTask(statePath, runLogPath, state, taskKey, outcome) {
  const task = state.tasks.find((t) => t.key === taskKey);
  if (!task) return null;
  const finishedAt = new Date().toISOString();
  if (outcome !== null && typeof outcome === "object") {
    task.status = outcome.status ?? task.status;
    task.branch = outcome.branch;
    task.commitSha = outcome.commitSha;
    task.sonarStatus = outcome.sonarStatus;
    task.error = outcome.error;
  } else {
    task.status = outcome;
  }
  task.finishedAt = finishedAt;
  state.updatedAt = finishedAt;
  saveStateAtomic(statePath, state);
  appendRunEvent(runLogPath, { type: "task_finished", taskKey, outcome });
  return task;
}

export function finishRun(statePath, runLogPath, state, status = "completed") {
  const finishedAt = new Date().toISOString();
  state.status = status;
  state.finishedAt = finishedAt;
  state.updatedAt = finishedAt;
  saveStateAtomic(statePath, state);
  appendRunEvent(runLogPath, { type: "run_finished", status });
}
