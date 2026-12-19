import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { computeMonthlySpend, allocateSharedCosts, buildAuditToken, deduplicateInvoices } from "../targets/finops-ledger/ledger.mjs";

describe("finops-ledger", () => {
  describe("computeMonthlySpend", () => {
    test("aggregates amounts by month", () => {
      const records = [
        { month: "2024-01", amount: 100 },
        { month: "2024-01", amount: 200 },
        { month: "2024-02", amount: 50 },
      ];
      const result = computeMonthlySpend(records);
      assert.deepEqual(result, { "2024-01": 300, "2024-02": 50 });
    });

    test("handles missing month as unknown", () => {
      const records = [{ amount: 100 }];
      const result = computeMonthlySpend(records);
      assert.deepEqual(result, { unknown: 100 });
    });

    test("handles empty array", () => {
      const result = computeMonthlySpend([]);
      assert.deepEqual(result, {});
    });

    test("coerces amount strings to numbers", () => {
      const records = [{ month: "2024-01", amount: "150.50" }];
      const result = computeMonthlySpend(records);
      assert.deepEqual(result, { "2024-01": 150.5 });
    });
  });

  describe("allocateSharedCosts", () => {
    test("allocates shared costs proportionally by team weights", () => {
      const records = [
        { id: "1", type: "shared", amount: 100, month: "2024-01" },
        { id: "2", type: "direct", amount: 50, month: "2024-01" },
      ];
      const teamWeights = { teamA: 0.6, teamB: 0.4 };
      const result = allocateSharedCosts(records, teamWeights);
      
      assert.equal(result.length, 2);
      assert.equal(result[0].team, "teamA");
      assert.equal(result[0].amount, 60);
      assert.equal(result[0].originalRecordId, "1");
      assert.equal(result[0].month, "2024-01");
      
      assert.equal(result[1].team, "teamB");
      assert.equal(result[1].amount, 40);
      assert.equal(result[1].originalRecordId, "1");
      assert.equal(result[1].month, "2024-01");
    });

    test("ignores direct type records", () => {
      const records = [
        { id: "1", type: "shared", amount: 100, month: "2024-01" },
        { id: "2", type: "direct", amount: 50, month: "2024-01" },
        { id: "3", type: "direct", amount: 75, month: "2024-02" },
      ];
      const teamWeights = { teamA: 1 };
      const result = allocateSharedCosts(records, teamWeights);
      
      assert.equal(result.length, 1);
      assert.equal(result[0].amount, 100);
    });

    test("handles multiple shared records", () => {
      const records = [
        { id: "1", type: "shared", amount: 100, month: "2024-01" },
        { id: "2", type: "shared", amount: 200, month: "2024-01" },
      ];
      const teamWeights = { teamA: 0.5, teamB: 0.5 };
      const result = allocateSharedCosts(records, teamWeights);
      
      assert.equal(result.length, 4);
      // First record allocations
      assert.equal(result[0].amount, 50);
      assert.equal(result[1].amount, 50);
      // Second record allocations
      assert.equal(result[2].amount, 100);
      assert.equal(result[3].amount, 100);
    });

    test("handles empty records array", () => {
      const result = allocateSharedCosts([], { teamA: 1 });
      assert.deepEqual(result, []);
    });

    test("handles empty team weights", () => {
      const records = [{ id: "1", type: "shared", amount: 100, month: "2024-01" }];
      const result = allocateSharedCosts(records, {});
      assert.deepEqual(result, []);
    });

    test("coerces amount strings to numbers", () => {
      const records = [{ id: "1", type: "shared", amount: "200", month: "2024-01" }];
      const teamWeights = { teamA: 0.25, teamB: 0.75 };
      const result = allocateSharedCosts(records, teamWeights);
      
      assert.equal(result[0].amount, 50);
      assert.equal(result[1].amount, 150);
    });

    test("preserves month from original record", () => {
      const records = [
        { id: "1", type: "shared", amount: 100, month: "2024-01" },
        { id: "2", type: "shared", amount: 100, month: "2024-02" },
      ];
      const teamWeights = { teamA: 1 };
      const result = allocateSharedCosts(records, teamWeights);
      
      assert.equal(result[0].month, "2024-01");
      assert.equal(result[1].month, "2024-02");
    });
  });

  describe("buildAuditToken", () => {
    test("generates token with prefix, random part, and timestamp", () => {
      const token = buildAuditToken("audit");
      assert.match(token, /^audit-[a-z0-9]+-[0-9a-z]+$/);
    });

    test("generates different tokens on each call", () => {
      const token1 = buildAuditToken("test");
      const token2 = buildAuditToken("test");
      assert.notEqual(token1, token2);
    });
  });

  describe("deduplicateInvoices", () => {
    test("removes duplicates based on id, amount, and date", () => {
      const invoices = [
        { id: "1", amount: 100, date: "2024-01-01" },
        { id: "1", amount: 100, date: "2024-01-01" },
        { id: "2", amount: 200, date: "2024-01-01" },
      ];
      const result = deduplicateInvoices(invoices);
      assert.equal(result.length, 2);
      assert.equal(result[0].id, "1");
      assert.equal(result[1].id, "2");
    });

    test("keeps invoices with different amounts", () => {
      const invoices = [
        { id: "1", amount: 100, date: "2024-01-01" },
        { id: "1", amount: 200, date: "2024-01-01" },
      ];
      const result = deduplicateInvoices(invoices);
      assert.equal(result.length, 2);
    });

    test("keeps invoices with different dates", () => {
      const invoices = [
        { id: "1", amount: 100, date: "2024-01-01" },
        { id: "1", amount: 100, date: "2024-01-02" },
      ];
      const result = deduplicateInvoices(invoices);
      assert.equal(result.length, 2);
    });

    test("handles empty array", () => {
      const result = deduplicateInvoices([]);
      assert.deepEqual(result, []);
    });
  });
});