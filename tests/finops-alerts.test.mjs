import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { evaluateBudgetBreach, formatSlackDigest, rankTopCostDrivers } from '../targets/finops-ledger/alerts.mjs';

describe('evaluateBudgetBreach', () => {
  it('returns empty array when all spending is under budget', () => {
    const spendSummary = { ec2: 100, rds: 50, s3: 25 };
    const budgetConfig = { ec2: { limit: 200 }, rds: { limit: 100 }, s3: { limit: 50 } };
    
    const result = evaluateBudgetBreach(spendSummary, budgetConfig);
    
    assert.deepEqual(result, []);
  });

  it('detects low severity breach (1-10% over limit)', () => {
    const spendSummary = { ec2: 105 };
    const budgetConfig = { ec2: { limit: 100 } };
    
    const result = evaluateBudgetBreach(spendSummary, budgetConfig);
    
    assert.equal(result.length, 1);
    assert.equal(result[0].category, 'ec2');
    assert.equal(result[0].severity, 'low');
    assert.equal(result[0].spend, 105);
    assert.equal(result[0].limit, 100);
    assert.equal(result[0].percentageOver, 5);
  });

  it('detects medium severity breach (10-20% over limit)', () => {
    const spendSummary = { ec2: 115 };
    const budgetConfig = { ec2: { limit: 100 } };
    
    const result = evaluateBudgetBreach(spendSummary, budgetConfig);
    
    assert.equal(result.length, 1);
    assert.equal(result[0].severity, 'medium');
    assert.equal(result[0].percentageOver, 15);
  });

  it('detects high severity breach (20-50% over limit)', () => {
    const spendSummary = { ec2: 125 };
    const budgetConfig = { ec2: { limit: 100 } };
    
    const result = evaluateBudgetBreach(spendSummary, budgetConfig);
    
    assert.equal(result.length, 1);
    assert.equal(result[0].severity, 'high');
    assert.equal(result[0].percentageOver, 25);
  });

  it('detects critical severity breach (>50% over limit)', () => {
    const spendSummary = { ec2: 160 };
    const budgetConfig = { ec2: { limit: 100 } };
    
    const result = evaluateBudgetBreach(spendSummary, budgetConfig);
    
    assert.equal(result.length, 1);
    assert.equal(result[0].severity, 'critical');
    assert.equal(result[0].percentageOver, 60);
  });

  it('handles multiple categories with different severities', () => {
    const spendSummary = { ec2: 105, rds: 115, s3: 125, lambda: 160 };
    const budgetConfig = { ec2: { limit: 100 }, rds: { limit: 100 }, s3: { limit: 100 }, lambda: { limit: 100 } };
    
    const result = evaluateBudgetBreach(spendSummary, budgetConfig);
    
    assert.equal(result.length, 4);
    const severities = result.map(r => r.severity).sort();
    assert.deepEqual(severities, ['critical', 'high', 'low', 'medium']);
  });

  it('skips categories without budget config', () => {
    const spendSummary = { ec2: 100, rds: 200, unknown: 500 };
    const budgetConfig = { ec2: { limit: 100 }, rds: { limit: 150 } };
    
    const result = evaluateBudgetBreach(spendSummary, budgetConfig);
    
    assert.equal(result.length, 1);
    assert.equal(result[0].category, 'rds');
    assert.equal(result[0].severity, 'high');
  });

  it('handles exactly at limit (no breach)', () => {
    const spendSummary = { ec2: 100 };
    const budgetConfig = { ec2: { limit: 100 } };
    
    const result = evaluateBudgetBreach(spendSummary, budgetConfig);
    
    assert.deepEqual(result, []);
  });

  it('handles zero spend', () => {
    const spendSummary = { ec2: 0 };
    const budgetConfig = { ec2: { limit: 100 } };
    
    const result = evaluateBudgetBreach(spendSummary, budgetConfig);
    
    assert.deepEqual(result, []);
  });

  it('handles empty spend summary', () => {
    const spendSummary = {};
    const budgetConfig = { ec2: { limit: 100 } };
    
    const result = evaluateBudgetBreach(spendSummary, budgetConfig);
    
    assert.deepEqual(result, []);
  });

  it('handles empty budget config', () => {
    const spendSummary = { ec2: 100 };
    const budgetConfig = {};
    
    const result = evaluateBudgetBreach(spendSummary, budgetConfig);
    
    assert.deepEqual(result, []);
  });

  it('handles undefined budget config for category', () => {
    const spendSummary = { ec2: 100 };
    const budgetConfig = { ec2: undefined };
    
    const result = evaluateBudgetBreach(spendSummary, budgetConfig);
    
    assert.deepEqual(result, []);
  });

  it('handles zero budget limit', () => {
    const spendSummary = { ec2: 10 };
    const budgetConfig = { ec2: { limit: 0 } };
    
    const result = evaluateBudgetBreach(spendSummary, budgetConfig);
    
    assert.equal(result.length, 1);
    assert.equal(result[0].severity, 'critical');
  });

  it('handles negative spend', () => {
    const spendSummary = { ec2: -50 };
    const budgetConfig = { ec2: { limit: 100 } };
    
    const result = evaluateBudgetBreach(spendSummary, budgetConfig);
    
    assert.deepEqual(result, []);
  });
});

describe('formatSlackDigest', () => {
  it('returns no breaches message for empty array', () => {
    const result = formatSlackDigest([]);
    
    assert.equal(result, '*No budget breaches detected.*');
  });

  it('returns no breaches message for null', () => {
    const result = formatSlackDigest(null);
    
    assert.equal(result, '*No budget breaches detected.*');
  });

  it('returns no breaches message for undefined', () => {
    const result = formatSlackDigest(undefined);
    
    assert.equal(result, '*No budget breaches detected.*');
  });

  it('formats single critical breach with fire emoji', () => {
    const breaches = [{
      category: 'ec2',
      spend: 200,
      limit: 100,
      severity: 'critical',
      percentageOver: 100
    }];
    
    const result = formatSlackDigest(breaches);
    
    assert.match(result, /:fire:/);
    assert.match(result, /\*ec2\*/);
    assert.match(result, /\$200\.00/);
    assert.match(result, /\$100\.00/);
    assert.match(result, /CRITICAL/);
  });

  it('formats single high breach with warning emoji', () => {
    const breaches = [{
      category: 'rds',
      spend: 150,
      limit: 100,
      severity: 'high',
      percentageOver: 50
    }];
    
    const result = formatSlackDigest(breaches);
    
    assert.match(result, /:warning:/);
    assert.match(result, /\*rds\*/);
    assert.match(result, /HIGH/);
  });

  it('formats single medium breach with info emoji', () => {
    const breaches = [{
      category: 's3',
      spend: 110,
      limit: 100,
      severity: 'medium',
      percentageOver: 10
    }];
    
    const result = formatSlackDigest(breaches);
    
    assert.match(result, /:information_source:/);
    assert.match(result, /\*s3\*/);
    assert.match(result, /MEDIUM/);
  });

  it('formats single low breach with info emoji', () => {
    const breaches = [{
      category: 'lambda',
      spend: 105,
      limit: 100,
      severity: 'low',
      percentageOver: 5
    }];
    
    const result = formatSlackDigest(breaches);
    
    assert.match(result, /:information_source:/);
    assert.match(result, /\*lambda\*/);
    assert.match(result, /LOW/);
  });

  it('formats multiple breaches of different severities', () => {
    const breaches = [
      { category: 'ec2', spend: 200, limit: 100, severity: 'critical', percentageOver: 100 },
      { category: 'rds', spend: 150, limit: 100, severity: 'high', percentageOver: 50 },
      { category: 's3', spend: 110, limit: 100, severity: 'medium', percentageOver: 10 },
      { category: 'lambda', spend: 105, limit: 100, severity: 'low', percentageOver: 5 }
    ];
    
    const result = formatSlackDigest(breaches);
    
    const lines = result.split('\n');
    assert.equal(lines.length, 4);
    assert.match(lines[0], /:fire:/);
    assert.match(lines[1], /:warning:/);
    assert.match(lines[2], /:information_source:/);
    assert.match(lines[3], /:information_source:/);
  });

  it('handles breach with decimal spend values', () => {
    const breaches = [{
      category: 'ec2',
      spend: 123.456,
      limit: 100.001,
      severity: 'high',
      percentageOver: 23.45
    }];
    
    const result = formatSlackDigest(breaches);
    
    assert.match(result, /\$123\.46/);
    assert.match(result, /\$100\.00/);
  });
});

describe('rankTopCostDrivers', () => {
  it('returns records sorted in descending order by amount', () => {
    const records = [
      { service: 'ec2', amount: 100, severity: 'low' },
      { service: 'rds', amount: 300, severity: 'high' },
      { service: 's3', amount: 200, severity: 'medium' }
    ];
    
    const result = rankTopCostDrivers(records, 10);
    
    assert.equal(result.length, 3);
    assert.equal(result[0].service, 'rds');
    assert.equal(result[1].service, 's3');
    assert.equal(result[2].service, 'ec2');
  });

  it('truncates to limit', () => {
    const records = [
      { service: 'ec2', amount: 100, severity: 'low' },
      { service: 'rds', amount: 300, severity: 'high' },
      { service: 's3', amount: 200, severity: 'medium' },
      { service: 'lambda', amount: 50, severity: 'low' }
    ];
    
    const result = rankTopCostDrivers(records, 2);
    
    assert.equal(result.length, 2);
    assert.equal(result[0].service, 'rds');
    assert.equal(result[1].service, 's3');
  });

  it('returns empty array for empty input', () => {
    const result = rankTopCostDrivers([], 10);
    
    assert.deepEqual(result, []);
  });

  it('throws for null input (current behavior)', () => {
    assert.throws(() => rankTopCostDrivers(null, 10), TypeError);
  });

  it('throws for undefined input (current behavior)', () => {
    assert.throws(() => rankTopCostDrivers(undefined, 10), TypeError);
  });

  it('handles limit larger than array', () => {
    const records = [
      { service: 'ec2', amount: 100, severity: 'low' },
      { service: 'rds', amount: 300, severity: 'high' }
    ];
    
    const result = rankTopCostDrivers(records, 10);
    
    assert.equal(result.length, 2);
  });

  it('handles limit of 0', () => {
    const records = [
      { service: 'ec2', amount: 100, severity: 'low' },
      { service: 'rds', amount: 300, severity: 'high' }
    ];
    
    const result = rankTopCostDrivers(records, 0);
    
    assert.deepEqual(result, []);
  });

  it('handles negative limit', () => {
    const records = [
      { service: 'ec2', amount: 100, severity: 'low' },
      { service: 'rds', amount: 300, severity: 'high' }
    ];
    
    const result = rankTopCostDrivers(records, -5);
    
    assert.deepEqual(result, []);
  });

  it('includes severityRank in output - sorted by amount desc first', () => {
    const records = [
      { service: 'ec2', amount: 100, severity: 'critical' },
      { service: 'rds', amount: 300, severity: 'low' }
    ];
    
    const result = rankTopCostDrivers(records, 10);
    
    // Sorted by amount desc: rds (300) first, then ec2 (100)
    assert.equal(result[0].service, 'rds');
    assert.equal(result[0].severityRank, 1); // low = 1
    assert.equal(result[1].service, 'ec2');
    assert.equal(result[1].severityRank, 4); // critical = 4
  });

  it('handles unknown severity with rank 0', () => {
    const records = [
      { service: 'ec2', amount: 100, severity: 'unknown' }
    ];
    
    const result = rankTopCostDrivers(records, 10);
    
    assert.equal(result[0].severityRank, 0);
  });

  it('handles missing severity with rank 0', () => {
    const records = [
      { service: 'ec2', amount: 100 }
    ];
    
    const result = rankTopCostDrivers(records, 10);
    
    assert.equal(result[0].severityRank, 0);
  });

  it('handles string amounts', () => {
    const records = [
      { service: 'ec2', amount: '100', severity: 'low' },
      { service: 'rds', amount: '300', severity: 'high' }
    ];
    
    const result = rankTopCostDrivers(records, 10);
    
    assert.equal(result[0].service, 'rds');
    assert.equal(result[1].service, 'ec2');
  });

  it('does not mutate original array - note: current implementation mutates (sorts in place)', () => {
    const records = [
      { service: 'ec2', amount: 100, severity: 'low' },
      { service: 'rds', amount: 300, severity: 'high' },
      { service: 's3', amount: 200, severity: 'medium' }
    ];
    const originalOrder = records.map(r => r.service);
    
    rankTopCostDrivers(records, 10);
    
    // Current implementation mutates the array (uses .sort() in place)
    const afterOrder = records.map(r => r.service);
    assert.notDeepEqual(afterOrder, originalOrder);
  });
});