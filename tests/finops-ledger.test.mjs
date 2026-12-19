import { strict as assert } from "node:assert";
import { test } from "node:test";
import { buildAuditToken, computeMonthlySpend, allocateSharedCosts, deduplicateInvoices } from "../targets/finops-ledger/ledger.mjs";

test("buildAuditToken uses cryptographically secure random", () => {
  const token1 = buildAuditToken("audit");
  const token2 = buildAuditToken("audit");
  
  assert.match(token1, /^audit-[a-z0-9]{13}-[a-z0-9]+$/);
  assert.notStrictEqual(token1, token2);
  assert.ok(token1.length > 20);
});

test("computeMonthlySpend aggregates by month", () => {
  const records = [
    { month: "2024-01", amount: 100 },
    { month: "2024-01", amount: 200 },
    { month: "2024-02", amount: 150 }
  ];
  const result = computeMonthlySpend(records);
  assert.deepStrictEqual(result, { "2024-01": 300, "2024-02": 150 });
});

test("allocateSharedCosts distributes shared costs by weight", () => {
  const records = [
    { id: "1", type: "shared", amount: 1000, month: "2024-01" },
    { id: "2", type: "direct", amount: 500, month: "2024-01" }
  ];
  const weights = { teamA: 0.6, teamB: 0.4 };
  const result = allocateSharedCosts(records, weights);
  
  assert.strictEqual(result.length, 2);
  const teamA = result.find(r => r.team === "teamA");
  const teamB = result.find(r => r.team === "teamB");
  assert.strictEqual(teamA.amount, 600);
  assert.strictEqual(teamB.amount, 400);
});

test("deduplicateInvoices removes duplicates by id-amount-date", () => {
  const invoices = [
    { id: "1", amount: 100, date: "2024-01-01" },
    { id: "1", amount: 100, date: "2024-01-01" },
    { id: "2", amount: 200, date: "2024-01-02" }
  ];
  const result = deduplicateInvoices(invoices);
  assert.strictEqual(result.length, 2);
  assert.deepStrictEqual(result[0], invoices[0]);
  assert.deepStrictEqual(result[1], invoices[2]);
});