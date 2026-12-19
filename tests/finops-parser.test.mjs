import { describe, it, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { parseUsageCsv, parseBillingJson, normalizeRegionCode } from '../targets/finops-ledger/parser.mjs';

describe('parseUsageCsv', () => {
  it('parses valid multi-row CSV', () => {
    const csv = `service,region,cost
ec2,us-east-1,100.50
rds,us-west-2,200.75
s3,eu-west-1,50.25`;
    
    const result = parseUsageCsv(csv);
    
    assert.equal(result.length, 3);
    assert.deepEqual(result[0], { service: 'ec2', region: 'us-east-1', cost: '100.50' });
    assert.deepEqual(result[1], { service: 'rds', region: 'us-west-2', cost: '200.75' });
    assert.deepEqual(result[2], { service: 's3', region: 'eu-west-1', cost: '50.25' });
  });

  it('handles blank lines', () => {
    const csv = `service,region,cost
ec2,us-east-1,100.50

rds,us-west-2,200.75

`;
    
    const result = parseUsageCsv(csv);
    
    assert.equal(result.length, 2);
    assert.deepEqual(result[0], { service: 'ec2', region: 'us-east-1', cost: '100.50' });
    assert.deepEqual(result[1], { service: 'rds', region: 'us-west-2', cost: '200.75' });
  });

  it('handles empty lines with only whitespace', () => {
    const csv = `service,region,cost
ec2,us-east-1,100.50
   
rds,us-west-2,200.75`;
    
    const result = parseUsageCsv(csv);
    
    assert.equal(result.length, 2);
  });

  it('handles empty CSV (only headers)', () => {
    const csv = `service,region,cost`;
    
    const result = parseUsageCsv(csv);
    
    assert.equal(result.length, 0);
  });

  it('handles completely empty string', () => {
    const result = parseUsageCsv('');
    
    assert.equal(result.length, 0);
  });

  it('handles missing values as empty strings', () => {
    const csv = `service,region,cost
ec2,,100.50
,us-west-2,
s3,eu-west-1`;
    
    const result = parseUsageCsv(csv);
    
    assert.equal(result.length, 3);
    assert.deepEqual(result[0], { service: 'ec2', region: '', cost: '100.50' });
    assert.deepEqual(result[1], { service: '', region: 'us-west-2', cost: '' });
    assert.deepEqual(result[2], { service: 's3', region: 'eu-west-1', cost: '' });
  });

  it('handles trailing commas', () => {
    const csv = `service,region,cost
ec2,us-east-1,100.50,
rds,us-west-2,200.75,extra`;
    
    const result = parseUsageCsv(csv);
    
    assert.equal(result.length, 2);
    assert.deepEqual(result[0], { service: 'ec2', region: 'us-east-1', cost: '100.50' });
    assert.deepEqual(result[1], { service: 'rds', region: 'us-west-2', cost: '200.75' });
  });
});

describe('parseBillingJson', () => {
  it('parses valid JSON object', () => {
    const json = JSON.stringify({ service: 'ec2', region: 'us-east-1', cost: 100.50 });
    
    const result = parseBillingJson(json);
    
    assert.equal(result.length, 1);
    assert.deepEqual(result[0], { service: 'ec2', region: 'us-east-1', cost: 100.50, normalizedRegion: 'us-east' });
  });

  it('parses valid JSON array', () => {
    const json = JSON.stringify([
      { service: 'ec2', region: 'us-east-1', cost: 100.50 },
      { service: 'rds', region: 'us-west-2', cost: 200.75 }
    ]);
    
    const result = parseBillingJson(json);
    
    assert.equal(result.length, 2);
    assert.deepEqual(result[0], { service: 'ec2', region: 'us-east-1', cost: 100.50, normalizedRegion: 'us-east' });
    assert.deepEqual(result[1], { service: 'rds', region: 'us-west-2', cost: 200.75, normalizedRegion: 'us-west' });
  });

  it('handles invalid JSON gracefully', () => {
    const result = parseBillingJson('not valid json');
    
    assert.deepEqual(result, [{ normalizedRegion: 'unknown' }]);
  });

  it('handles empty JSON object', () => {
    const result = parseBillingJson('{}');
    
    assert.equal(result.length, 1);
    assert.deepEqual(result[0], { normalizedRegion: 'unknown' });
  });

  it('handles null JSON', () => {
    const result = parseBillingJson('null');
    
    assert.deepEqual(result, []);
  });

  it('handles undefined-like JSON', () => {
    const result = parseBillingJson('undefined');
    
    assert.deepEqual(result, [{ normalizedRegion: 'unknown' }]);
  });

  it('handles empty string', () => {
    const result = parseBillingJson('');
    
    assert.deepEqual(result, [{ normalizedRegion: 'unknown' }]);
  });

  it('handles array with missing region', () => {
    const json = JSON.stringify([{ service: 'ec2', cost: 100.50 }]);
    
    const result = parseBillingJson(json);
    
    assert.equal(result.length, 1);
    assert.deepEqual(result[0], { service: 'ec2', cost: 100.50, normalizedRegion: 'unknown' });
  });
});

describe('normalizeRegionCode', () => {
  it('maps us-east-1 to us-east', () => {
    assert.equal(normalizeRegionCode('us-east-1'), 'us-east');
  });

  it('maps us-east-2 to us-east', () => {
    assert.equal(normalizeRegionCode('us-east-2'), 'us-east');
  });

  it('maps us-west-1 to us-west', () => {
    assert.equal(normalizeRegionCode('us-west-1'), 'us-west');
  });

  it('maps us-west-2 to us-west', () => {
    assert.equal(normalizeRegionCode('us-west-2'), 'us-west');
  });

  it('maps eu-west-1 to eu', () => {
    assert.equal(normalizeRegionCode('eu-west-1'), 'eu');
  });

  it('maps eu-west-2 to eu', () => {
    assert.equal(normalizeRegionCode('eu-west-2'), 'eu');
  });

  it('maps eu-central-1 to eu', () => {
    assert.equal(normalizeRegionCode('eu-central-1'), 'eu');
  });

  it('maps ap-southeast-1 to apac', () => {
    assert.equal(normalizeRegionCode('ap-southeast-1'), 'apac');
  });

  it('maps ap-southeast-2 to apac', () => {
    assert.equal(normalizeRegionCode('ap-southeast-2'), 'apac');
  });

  it('maps ap-northeast-1 to apac', () => {
    assert.equal(normalizeRegionCode('ap-northeast-1'), 'apac');
  });

  it('handles uppercase region codes - exact match only (current behavior)', () => {
    // Current implementation does exact string match, so uppercase returns 'other'
    assert.equal(normalizeRegionCode('US-EAST-1'), 'other');
    assert.equal(normalizeRegionCode('Us-East-1'), 'other');
    // Lowercase works
    assert.equal(normalizeRegionCode('us-east-1'), 'us-east');
  });

  it('handles whitespace around region codes - exact match only (current behavior)', () => {
    // Current implementation does exact string match, so whitespace returns 'other'
    assert.equal(normalizeRegionCode('  us-east-1  '), 'other');
    assert.equal(normalizeRegionCode('\tus-west-2\n'), 'other');
    // Without whitespace works
    assert.equal(normalizeRegionCode('us-east-1'), 'us-east');
    assert.equal(normalizeRegionCode('us-west-2'), 'us-west');
  });

  it('falls back to first segment for unknown pattern-matched regions', () => {
    assert.equal(normalizeRegionCode('sa-east-1'), 'sa');
    assert.equal(normalizeRegionCode('ca-central-1'), 'ca');
    assert.equal(normalizeRegionCode('me-south-1'), 'me');
  });

  it('returns unknown for undefined region', () => {
    assert.equal(normalizeRegionCode(undefined), 'unknown');
  });

  it('returns unknown for empty string region', () => {
    assert.equal(normalizeRegionCode(''), 'unknown');
  });

  it('returns other for non-matching region format', () => {
    assert.equal(normalizeRegionCode('invalid-region'), 'other');
    assert.equal(normalizeRegionCode('us-east'), 'other');
    assert.equal(normalizeRegionCode('random'), 'other');
  });

  it('returns unknown for null region (current behavior)', () => {
    // null == undefined is true in JS, so it hits the undefined/empty check
    assert.equal(normalizeRegionCode(null), 'unknown');
  });
});