import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getRuntimeInfo } from "../src/health.mjs";

test("getRuntimeInfo returns runtime info", () => {
  const info = getRuntimeInfo();
  assert.ok(info);
  assert.strictEqual(info.name, "nightshift-steward");
  assert.strictEqual(info.version, "0.1.0");
  assert.strictEqual(info.runtime, process.version);
  assert.strictEqual(info.platform, process.platform);
});
