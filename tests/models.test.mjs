import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  collectNimKeys,
  selectKeyForRole,
  createNimProvider,
  DEFAULT_NIM_BASE_URL,
  DEFAULT_NIM_MODEL,
} from "../src/models.mjs";

describe("models", () => {
  describe("collectNimKeys", () => {
    test("collects keys from env vars", () => {
      const env = {
        NVIDIA_API_KEY: "key-1",
        NVIDIA_API_KEY_2: "key-2",
        NVIDIA_API_KEY_3: "key-3",
      };
      const keys = collectNimKeys(env);
      assert.deepEqual(keys, ["key-1", "key-2", "key-3"]);
    });

    test("deduplicates keys", () => {
      const env = {
        NVIDIA_API_KEY: "same-key",
        NVIDIA_API_KEY_2: "same-key",
        NVIDIA_API_KEY_3: "different-key",
      };
      const keys = collectNimKeys(env);
      assert.deepEqual(keys, ["same-key", "different-key"]);
    });

    test("skips empty and undefined values", () => {
      const env = {
        NVIDIA_API_KEY: "valid-key",
        NVIDIA_API_KEY_2: "",
        NVIDIA_API_KEY_3: undefined,
      };
      const keys = collectNimKeys(env);
      assert.deepEqual(keys, ["valid-key"]);
    });

    test("returns empty array when no keys present", () => {
      const env = {};
      const keys = collectNimKeys(env);
      assert.deepEqual(keys, []);
    });
  });

  describe("selectKeyForRole", () => {
    test("returns null for empty keys array", () => {
      const key = selectKeyForRole([], 0);
      assert.equal(key, null);
    });

    test("returns null for undefined keys", () => {
      const key = selectKeyForRole(undefined, 0);
      assert.equal(key, null);
    });

    test("rotates through keys based on role index", () => {
      const keys = ["key-a", "key-b", "key-c"];
      assert.equal(selectKeyForRole(keys, 0), "key-a");
      assert.equal(selectKeyForRole(keys, 1), "key-b");
      assert.equal(selectKeyForRole(keys, 2), "key-c");
      assert.equal(selectKeyForRole(keys, 3), "key-a");
      assert.equal(selectKeyForRole(keys, 4), "key-b");
      assert.equal(selectKeyForRole(keys, 5), "key-c");
    });

    test("works with single key", () => {
      const keys = ["only-key"];
      assert.equal(selectKeyForRole(keys, 0), "only-key");
      assert.equal(selectKeyForRole(keys, 1), "only-key");
      assert.equal(selectKeyForRole(keys, 100), "only-key");
    });
  });

  describe("createNimProvider", () => {
    test("throws clear error when apiKey is missing", () => {
      assert.throws(
        () => createNimProvider({ apiKey: "" }),
        { message: /Missing NVIDIA API key/ }
      );
      assert.throws(
        () => createNimProvider({ apiKey: undefined }),
        { message: /Missing NVIDIA API key/ }
      );
      assert.throws(
        () => createNimProvider({}),
        { message: /Missing NVIDIA API key/ }
      );
    });

    test("throws clear error when apiKey is whitespace only", () => {
      assert.throws(
        () => createNimProvider({ apiKey: "   " }),
        { message: /Missing NVIDIA API key/ }
      );
    });

    test("creates valid provider with apiKey", () => {
      const provider = createNimProvider({ apiKey: "test-key-123" });
      assert.ok(provider);
      assert.equal(provider.id, `nvidia:${DEFAULT_NIM_MODEL}`);
      assert.equal(provider.options.baseUrl, DEFAULT_NIM_BASE_URL);
      assert.equal(provider.options.model, DEFAULT_NIM_MODEL);
      assert.equal(provider.options.apiKey, "test-key-123");
    });

    test("allows custom model and baseUrl", () => {
      const provider = createNimProvider({
        apiKey: "test-key",
        model: "custom/model",
        baseUrl: "https://custom.url/v1",
        id: "custom-id",
      });
      assert.equal(provider.id, "custom-id");
      assert.equal(provider.options.baseUrl, "https://custom.url/v1");
      assert.equal(provider.options.model, "custom/model");
    });

    test("trims apiKey whitespace", () => {
      const provider = createNimProvider({ apiKey: "  trimmed-key  " });
      assert.equal(provider.options.apiKey, "trimmed-key");
    });
  });

  describe("constants", () => {
    test("DEFAULT_NIM_BASE_URL is correct", () => {
      assert.equal(DEFAULT_NIM_BASE_URL, "https://integrate.api.nvidia.com/v1");
    });

    test("DEFAULT_NIM_MODEL is correct", () => {
      assert.equal(DEFAULT_NIM_MODEL, "nvidia/nemotron-3.5-super-vl-120b-a12b");
    });
  });
});