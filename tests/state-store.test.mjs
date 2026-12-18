import { describe, it } from "node:test";
import { strict as assert } from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as store from "../src/state-store.mjs";

const tmpDir = mkdtempSync(join(tmpdir(), "state-store-test-"));

try {
  describe("state-store", () => {
    it("atomic save/load round-trip leaves no temp file", () => {
      const statePath = join(tmpDir, "state.json");
      assert.strictEqual(store.loadState(statePath), null);

      store.saveStateAtomic(statePath, { foo: 1, bar: [1, 2, 3] });
      assert.ok(existsSync(statePath));
      assert.deepStrictEqual(store.loadState(statePath), { foo: 1, bar: [1, 2, 3] });

      assert.ok(!existsSync(`${statePath}.tmp.${process.pid}`));
    });

    it("missing run log returns empty array", () => {
      const runLogPath = join(tmpDir, "missing.log");
      assert.deepStrictEqual(store.readRunEvents(runLogPath), []);
    });

    it("appendRunEvent then readRunEvents", () => {
      const runLogPath = join(tmpDir, "run.log");
      store.appendRunEvent(runLogPath, { type: "run_started", runId: "r1" });
      store.appendRunEvent(runLogPath, { type: "task_claimed", taskKey: "t1" });

      const events = store.readRunEvents(runLogPath);
      assert.strictEqual(events.length, 2);
      assert.strictEqual(events[0].type, "run_started");
      assert.strictEqual(events[0].runId, "r1");
      assert.ok(typeof events[0].ts === "string");
      assert.strictEqual(events[1].type, "task_claimed");
      assert.strictEqual(events[1].taskKey, "t1");

      const raw = readFileSync(runLogPath, "utf8");
      const lines = raw.split("\n").filter((line) => line.length > 0);
      assert.strictEqual(lines.length, 2);
      for (const line of lines) {
        const parsed = JSON.parse(line);
        assert.ok(typeof parsed.ts === "string");
      }
    });

    it("pull-the-plug recovery invariance", () => {
      const statePath = join(tmpDir, "recover.json");
      const runLogPath = join(tmpDir, "recover.log");
      const tasks = [
        { key: "t1", title: "one" },
        { key: "t2", title: "two" },
        { key: "t3", title: "three" },
      ];

      const first = store.createOrResumeRun({ statePath, runLogPath, runId: "r1", tasks });
      assert.strictEqual(first.resumed, false);
      assert.strictEqual(first.state.status, "running");
      assert.strictEqual(first.state.resumptions, 0);
      assert.deepStrictEqual(
        first.state.tasks.map((t) => ({ key: t.key, status: t.status, attempts: t.attempts })),
        [
          { key: "t1", status: "pending", attempts: 0 },
          { key: "t2", status: "pending", attempts: 0 },
          { key: "t3", status: "pending", attempts: 0 },
        ],
      );

      const claimed1 = store.claimNextTask(statePath, runLogPath, first.state);
      assert.strictEqual(claimed1.key, "t1");
      assert.strictEqual(claimed1.status, "in_progress");
      assert.strictEqual(claimed1.attempts, 1);

      const completed1 = store.completeTask(statePath, runLogPath, first.state, "t1", "merged");
      assert.strictEqual(completed1.status, "merged");

      const claimed2 = store.claimNextTask(statePath, runLogPath, first.state);
      assert.strictEqual(claimed2.key, "t2");
      assert.strictEqual(claimed2.status, "in_progress");

      const resumed = store.createOrResumeRun({ statePath, runLogPath, runId: "r1" });
      assert.strictEqual(resumed.resumed, true);
      assert.strictEqual(resumed.state.resumptions, 1);

      const byKey = Object.fromEntries(resumed.state.tasks.map((t) => [t.key, t.status]));
      assert.strictEqual(byKey.t1, "merged");
      assert.strictEqual(byKey.t2, "pending");
      assert.strictEqual(byKey.t3, "pending");

      const next1 = store.claimNextTask(statePath, runLogPath, resumed.state);
      assert.strictEqual(next1.key, "t2");
      assert.strictEqual(next1.status, "in_progress");

      const next2 = store.claimNextTask(statePath, runLogPath, resumed.state);
      assert.strictEqual(next2.key, "t3");
      assert.strictEqual(next2.status, "in_progress");

      const none = store.claimNextTask(statePath, runLogPath, resumed.state);
      assert.strictEqual(none, null);

      store.finishRun(statePath, runLogPath, resumed.state, "completed");
      assert.strictEqual(resumed.state.status, "completed");
    });
  });
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
