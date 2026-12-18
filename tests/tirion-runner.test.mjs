import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runTirionTask } from "../src/tirion-runner.mjs";
import { FileSubagentSessionStore } from "@future-agi/omega-core";

// Set OMEGA_STORE_KEY for tests
const testStoreKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
process.env.OMEGA_STORE_KEY = testStoreKey;

describe("tirion-runner", () => {
  let tmpDir;
  let mockTirionPath;

  before(() => {
    tmpDir = join(tmpdir(), `tirion-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });

    // Write mock tirion script
    mockTirionPath = join(tmpDir, "mock-tirion.mjs");
    const mockScript = `import { join } from "node:path";
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
let resultFile = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--result-file" && i + 1 < args.length) {
    resultFile = args[i + 1];
    break;
  }
}

if (!resultFile) {
  console.error("Missing --result-file argument");
  process.exit(1);
}

const outcome = process.env.MOCK_FAIL === "1" ? "failure" : "success";
const summary = process.env.MOCK_FAIL === "1" ? "mock failed intentionally" : "patched cleanly";

writeFileSync(resultFile, JSON.stringify({ outcome, summary }), "utf8");

console.log("MOCK_OK");

if (process.env.MOCK_FAIL === "1") {
  process.exit(2);
}
process.exit(0);`;
    writeFileSync(mockTirionPath, mockScript, "utf8");
  });

  after(() => {
    try { rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  test("runTirionTask succeeds with mock tirion", async () => {
    const repoRoot = join(tmpDir, "repo");
    mkdirSync(repoRoot, { recursive: true });
    const stateDir = join(tmpDir, "state");
    const resultFile = join(stateDir, "result.json");

    const result = await runTirionTask({
      repoRoot,
      stateDir,
      promptText: "Test prompt for tirion",
      commandOverride: process.execPath,
      argsOverride: [mockTirionPath, "--result-file", resultFile],
      timeoutMs: 30000,
      resultFileOverride: resultFile,
    });

    console.log("DEBUG result:", JSON.stringify(result, null, 2));

    assert.equal(result.ok, true);
    assert.equal(result.exitCode, 0);
    assert.equal(result.resultJson.summary, "patched cleanly");
    assert.ok(result.stdout.includes("MOCK_OK"));
    assert.equal(result.status, "succeeded");

    // Verify session was persisted
    const sessionStore = new FileSubagentSessionStore(join(stateDir, "tirion-sessions.json"));
    const sessions = await sessionStore.list();
    assert.ok(sessions.length > 0, "Session should be persisted");
    assert.equal(sessions[0].id, result.sessionId);
  });

  test("runTirionTask fails when mock tirion exits with error", async () => {
    const repoRoot = join(tmpDir, "repo-fail");
    mkdirSync(repoRoot, { recursive: true });
    const stateDir = join(tmpDir, "state-fail");

    const result = await runTirionTask({
      repoRoot,
      stateDir,
      promptText: "Test prompt for tirion failure",
      commandOverride: process.execPath,
      argsOverride: [mockTirionPath, "--result-file", join(stateDir, "result.json")],
      envOverride: { MOCK_FAIL: "1" },
      timeoutMs: 30000,
    });

    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 2);
    assert.equal(result.status, "failed");
  });
});