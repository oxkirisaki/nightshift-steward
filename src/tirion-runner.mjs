import { FileSubagentSessionStore, LocalSandbox, SubagentSupervisor, createShellSubagentProfile } from "@future-agi/omega-core";
import { existsSync, mkdirSync, writeFileSync, unlinkSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";

export function resolveTirionBinary() {
  if (process.env.TIRION_BIN) {
    return process.env.TIRION_BIN;
  }
  if (process.platform === "win32") {
    const candidate = join(process.env.LOCALAPPDATA || "", "Programs", "tirion", "tirion.exe");
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return "tirion";
}

export function buildTirionProfile({
  repoRoot,
  promptFilePath,
  resultFilePath,
  command,
  args,
  providerProfile = "nvidia2",
  model = "nvidia/nemotron-3.5-super-vl-120b-a12b",
  timeoutMs = 240000,
  env,
}) {
  const safeEnv = {
    PATH: process.env.PATH,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    APPDATA: process.env.APPDATA,
    USERPROFILE: process.env.USERPROFILE,
    HOME: process.env.HOME,
    SYSTEMROOT: process.env.SYSTEMROOT,
    ...env,
  };
  // Intentionally omit SONAR_TOKEN and GITHUB_TOKEN

  const finalArgs = args ?? [
    "--cd", repoRoot,
    "--build-provider-profile", providerProfile,
    "--build-base-model", model,
    "--prompt-permission-mode", "allow-and-record",
    "--format", "result-json",
    "--result-file", resultFilePath,
    "--timeout", String(Math.max(30, Math.floor(timeoutMs / 1000))),
    "--prompt", `@${promptFilePath}`,
  ];

  return createShellSubagentProfile({
    id: "tirion-surgeon",
    name: "Tirion CLI Surgeon",
    command: command ?? resolveTirionBinary(),
    args: finalArgs,
    cwd: repoRoot,
    env: safeEnv,
    timeoutMs,
  });
}

export async function runTirionTask({
  repoRoot,
  stateDir,
  promptText,
  providerProfile,
  model,
  commandOverride,
  argsOverride,
  envOverride,
  timeoutMs = 240000,
  resultFileOverride,
}) {
  mkdirSync(stateDir, { recursive: true });

  const randomSuffix = randomBytes(8).toString("hex");
  const promptFilePath = join(stateDir, `prompt-${Date.now()}-${randomSuffix}.txt`);
  const resultFilePath = resultFileOverride ?? join(stateDir, `result-${Date.now()}-${randomSuffix}.json`);

  writeFileSync(promptFilePath, promptText, "utf8");

  const store = new FileSubagentSessionStore(join(stateDir, "tirion-sessions.json"));
  const supervisor = new SubagentSupervisor({ store });
  const sandbox = new LocalSandbox({ mode: "local", root: repoRoot, inheritEnv: false });

  const profile = buildTirionProfile({
    repoRoot,
    promptFilePath,
    resultFilePath,
    command: commandOverride,
    args: argsOverride,
    providerProfile,
    model,
    timeoutMs,
    env: envOverride,
  });

  let session;
  let done;
  let resultJson = null;

  try {
    session = await supervisor.start({ task: promptText.slice(0, 500), profile, sandbox });
    done = await supervisor.wait(session.id);

    if (existsSync(resultFilePath)) {
      const content = readFileSync(resultFilePath, "utf8");
      resultJson = JSON.parse(content);
    }

    const exitCode = done.result?.exitCode ?? done.exitCode;
    const stdout = done.result?.stdout ?? done.stdout ?? "";
    const stderr = done.result?.stderr ?? done.stderr ?? "";
    const durationMs = done.result?.durationMs ?? done.durationMs ?? 0;

    return {
      ok: done.status === "succeeded" && exitCode === 0,
      status: done.status,
      exitCode,
      durationMs,
      sessionId: done.id,
      resultJson,
      stdout,
      stderr,
    };
  } finally {
    supervisor.dispose();
    try { unlinkSync(promptFilePath); } catch {}
    try { unlinkSync(resultFilePath); } catch {}
  }
}