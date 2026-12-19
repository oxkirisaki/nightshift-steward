/**
 * Tests for morning-report.mjs
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'os';
import { join } from 'path';
import { rm, mkdir } from 'fs/promises';
import {
  summarizeRunState,
  buildMorningReportMarkdown,
  buildMorningReportHtml,
  writeMorningReports
} from '../src/morning-report.mjs';

describe('morning-report', () => {
  let tempDir;

  before(async () => {
    tempDir = join(tmpdir(), `morning-report-test-${Date.now()}`);
    await mkdir(tempDir, { recursive: true });
  });

  after(async () => {
    try {
      await rm(tempDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  describe('summarizeRunState', () => {
    test('computes totals for merged tasks', () => {
      const state = {
        tasks: [
          { key: 'TASK-1', status: 'merged', branch: 'fix/1', commitSha: 'abc123', attempts: 1, resumptions: 0 },
          { key: 'TASK-2', status: 'merged', branch: 'fix/2', commitSha: 'def456', attempts: 2, resumptions: 1 }
        ]
      };
      const result = summarizeRunState(state);
      assert.equal(result.totals.total, 2);
      assert.equal(result.totals.merged, 2);
      assert.equal(result.totals.rejected, 0);
      assert.equal(result.totals.blocked, 0);
      assert.equal(result.totals.attempts, 3);
      assert.equal(result.totals.resumptions, 1);
      assert.equal(result.failures.length, 0);
    });

    test('computes totals for rejected tasks', () => {
      const state = {
        tasks: [
          { key: 'TASK-3', status: 'rejected', rejectionRule: 'coverage', error: 'Coverage below 80%', attempts: 1, resumptions: 0 }
        ]
      };
      const result = summarizeRunState(state);
      assert.equal(result.totals.total, 1);
      assert.equal(result.totals.merged, 0);
      assert.equal(result.totals.rejected, 1);
      assert.equal(result.failures.length, 1);
      assert.equal(result.failures[0].key, 'TASK-3');
      assert.equal(result.failures[0].rule, 'coverage');
      assert.equal(result.failures[0].status, 'rejected');
    });

    test('computes totals for blocked tasks', () => {
      const state = {
        tasks: [
          { key: 'TASK-4', status: 'blocked', blockedRule: 'dependency', error: 'Waiting on TASK-1', attempts: 1, resumptions: 0 }
        ]
      };
      const result = summarizeRunState(state);
      assert.equal(result.totals.blocked, 1);
      assert.equal(result.failures[0].status, 'blocked');
    });

    test('handles mixed statuses', () => {
      const state = {
        tasks: [
          { key: 'A', status: 'merged', attempts: 1, resumptions: 0 },
          { key: 'B', status: 'rejected', rejectionRule: 'bugs', attempts: 2, resumptions: 1 },
          { key: 'C', status: 'blocked', blockedRule: 'policy', attempts: 1, resumptions: 0 },
          { key: 'D', status: 'pending', attempts: 1, resumptions: 0 },
          { key: 'E', status: 'inProgress', attempts: 1, resumptions: 0 }
        ]
      };
      const result = summarizeRunState(state);
      assert.equal(result.totals.total, 5);
      assert.equal(result.totals.merged, 1);
      assert.equal(result.totals.rejected, 1);
      assert.equal(result.totals.blocked, 1);
      assert.equal(result.totals.pending, 1);
      assert.equal(result.totals.inProgress, 1);
      assert.equal(result.totals.attempts, 6);
      assert.equal(result.totals.resumptions, 1);
      assert.equal(result.failures.length, 2);
    });

    test('handles empty tasks array', () => {
      const state = { tasks: [] };
      const result = summarizeRunState(state);
      assert.equal(result.totals.total, 0);
      assert.equal(result.totals.merged, 0);
      assert.equal(result.totals.rejected, 0);
      assert.equal(result.failures.length, 0);
    });

    test('calculates elapsed minutes from events', () => {
      const state = { tasks: [] };
      const events = [
        { timestamp: '2024-01-01T00:00:00Z', message: 'start' },
        { timestamp: '2024-01-01T00:30:00Z', message: 'end' }
      ];
      const result = summarizeRunState(state, events);
      assert.equal(result.totals.elapsedMinutes, 30);
    });

    test('reads top-level state.resumptions without double-counting tasks', () => {
      const state = {
        resumptions: 3,
        tasks: [
          { key: 'TASK-1', status: 'merged', resumptions: 1 },
          { key: 'TASK-2', status: 'merged', resumptions: 2 }
        ]
      };
      const result = summarizeRunState(state);
      assert.equal(result.totals.resumptions, 3);
    });
  });

  describe('buildMorningReportMarkdown', () => {
    test('includes merged fixes table', () => {
      const state = {
        tasks: [
          { key: 'TASK-1', status: 'merged', branch: 'fix/bug', commitSha: 'abc123def' }
        ]
      };
      const md = buildMorningReportMarkdown({ state });
      assert.ok(md.includes('Merged Fixes'));
      assert.ok(md.includes('fix/bug'));
      assert.ok(md.includes('abc123de')); // truncated SHA
    });

    test('includes rejected failures section', () => {
      const state = {
        tasks: [
          { key: 'TASK-2', status: 'rejected', rejectionRule: 'coverage', error: 'Low coverage' }
        ]
      };
      const md = buildMorningReportMarkdown({ state });
      assert.ok(md.includes('What Went Wrong'));
      assert.ok(md.includes('TASK-2'));
      assert.ok(md.includes('coverage'));
      assert.ok(md.includes('Low coverage'));
    });

    test('includes blocked failures section', () => {
      const state = {
        tasks: [
          { key: 'TASK-3', status: 'blocked', blockedRule: 'dependency', error: 'Blocked' }
        ]
      };
      const md = buildMorningReportMarkdown({ state });
      assert.ok(md.includes('What Went Wrong'));
      assert.ok(md.includes('TASK-3'));
      assert.ok(md.includes('blocked'));
    });

    test('shows resumptions count', () => {
      const state = {
        tasks: [
          { key: 'TASK-1', status: 'merged', resumptions: 2 }
        ]
      };
      const md = buildMorningReportMarkdown({ state });
      assert.ok(md.includes('Pull-the-Plug Resumptions'));
      assert.ok(md.includes('2'));
    });

    test('escapes HTML in markdown output', () => {
      const state = {
        tasks: [
          { key: '<script>alert(1)</script>', status: 'merged', branch: 'fix/x', commitSha: 'abc' }
        ]
      };
      const md = buildMorningReportMarkdown({ state });
      // Markdown escapes HTML for safety
      assert.ok(md.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
      assert.ok(!md.includes('<script>alert(1)</script>'));
    });
  });

  describe('buildMorningReportHtml', () => {
    test('produces valid HTML5 structure', () => {
      const state = { tasks: [] };
      const html = buildMorningReportHtml({ state });
      assert.ok(html.startsWith('<!DOCTYPE html>'));
      assert.ok(html.includes('<html lang="en">'));
      assert.ok(html.includes('</html>'));
    });

    test('escapes HTML injection in task keys', () => {
      const state = {
        tasks: [
          { key: '<script>alert(1)</script>', status: 'merged', branch: 'fix/x', commitSha: 'abc' }
        ]
      };
      const html = buildMorningReportHtml({ state });
      // The script tag should be escaped
      assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
      assert.ok(!html.includes('<script>alert(1)</script>'));
    });

    test('escapes HTML in branch names', () => {
      const state = {
        tasks: [
          { key: 'TASK-1', status: 'merged', branch: '<img src=x onerror=alert(1)>', commitSha: 'abc' }
        ]
      };
      const html = buildMorningReportHtml({ state });
      assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
    });

    test('includes KPI grid with correct values', () => {
      const state = {
        tasks: [
          { key: 'A', status: 'merged', resumptions: 1 },
          { key: 'B', status: 'merged', resumptions: 0 },
          { key: 'C', status: 'rejected', rejectionRule: 'bugs', resumptions: 0 }
        ]
      };
      const html = buildMorningReportHtml({ state });
      assert.ok(html.includes('Merged Fixes'));
      assert.ok(html.includes('2')); // 2 merged
      assert.ok(html.includes('Pull-the-Plug Resumptions'));
      assert.ok(html.includes('1')); // 1 resumption
      assert.ok(html.includes('$0.00'));
    });

    test('includes SonarQube comparison cards', () => {
      const state = {
        tasks: [],
        sonarBefore: { bugs: 10, vulnerabilities: 5, code_smells: 20, coverage: 60, duplicated_lines_density: 5 },
        sonarAfter: { bugs: 5, vulnerabilities: 2, code_smells: 10, coverage: 80, duplicated_lines_density: 2 }
      };
      const html = buildMorningReportHtml({ state });
      assert.ok(html.includes('Before vs After SonarQube Metrics'));
      assert.ok(html.includes('Bugs'));
      assert.ok(html.includes('10'));
      assert.ok(html.includes('5'));
    });

    test('includes failure box for rejected tasks', () => {
      const state = {
        tasks: [
          { key: 'TASK-FAIL', status: 'rejected', rejectionRule: 'coverage', error: 'Coverage 45%' }
        ]
      };
      const html = buildMorningReportHtml({ state });
      assert.ok(html.includes('Honest Failure Analysis'));
      assert.ok(html.includes('TASK-FAIL'));
      assert.ok(html.includes('coverage'));
      assert.ok(html.includes('Coverage 45%'));
    });

    test('includes timeline from events', () => {
      const state = { tasks: [] };
      const events = [
        { timestamp: '2024-01-01T00:00:00Z', message: 'Started run' },
        { timestamp: '2024-01-01T00:05:00Z', message: 'Processing TASK-1' }
      ];
      const html = buildMorningReportHtml({ state, events });
      assert.ok(html.includes('Recent Timeline'));
      assert.ok(html.includes('Started run'));
      assert.ok(html.includes('Processing TASK-1'));
    });

    test('shows Sonar Quality Gate as Passed when no rejections', () => {
      const state = {
        tasks: [{ key: 'A', status: 'merged' }]
      };
      const html = buildMorningReportHtml({ state });
      assert.ok(html.includes('Passed'));
    });

    test('shows Sonar Quality Gate as Failed when rejections exist', () => {
      const state = {
        tasks: [{ key: 'A', status: 'rejected', rejectionRule: 'bugs' }]
      };
      const html = buildMorningReportHtml({ state });
      assert.ok(html.includes('Failed'));
    });

    test('shows Final Main Gate as Passed when state.finalQualityGate is OK even with rejections', () => {
      const state = {
        finalQualityGate: 'OK',
        tasks: [{ key: 'A', status: 'rejected', rejectionRule: 'bugs' }]
      };
      const html = buildMorningReportHtml({ state });
      assert.ok(html.includes('Final Main Gate'));
      assert.ok(html.includes('Passed'));
    });

    test('marks positive coverage delta as green and renders event.ts timeline timestamps', () => {
      const state = {
        tasks: [],
        metricsBefore: { bugs: 1, coverage: 77.3 },
        metricsAfter: { bugs: 2, coverage: 86.9 }
      };
      const events = [{ ts: '2026-12-19T12:00:00.000Z', type: 'run_resumed' }];
      const html = buildMorningReportHtml({ state, events });
      assert.ok(html.includes('sonar-delta negative">+9.6'));
      assert.ok(html.includes('sonar-delta positive">+1'));
      assert.ok(html.includes('run_resumed'));
      assert.ok(!html.includes('<span class="timeline-time"></span>'));
    });
  });

  describe('writeMorningReports', () => {
    test('creates both .md and .html files', async () => {
      const state = {
        tasks: [
          { key: 'TASK-1', status: 'merged', branch: 'fix/1', commitSha: 'abc123', resumptions: 1 },
          { key: 'TASK-2', status: 'rejected', rejectionRule: 'coverage', error: 'Low coverage' }
        ]
      };
      const result = await writeMorningReports({ state, events: [], outDir: tempDir });
      
      assert.ok(result.mdPath.endsWith('morning-report.md'));
      assert.ok(result.htmlPath.endsWith('morning-report.html'));
      assert.ok(result.summary);
      assert.equal(result.summary.merged, 1);
      assert.equal(result.summary.rejected, 1);
      assert.equal(result.summary.resumptions, 1);
    });

    test('writes correct content to files', async () => {
      const state = {
        tasks: [
          { key: 'TASK-1', status: 'merged', branch: 'fix/test', commitSha: 'abc123def' }
        ]
      };
      await writeMorningReports({ state, events: [], outDir: tempDir });
      
      const fs = await import('fs/promises');
      const mdContent = await fs.readFile(join(tempDir, 'morning-report.md'), 'utf8');
      const htmlContent = await fs.readFile(join(tempDir, 'morning-report.html'), 'utf8');
      
      assert.ok(mdContent.includes('Good Morning'));
      assert.ok(mdContent.includes('fix/test'));
      assert.ok(htmlContent.includes('<!DOCTYPE html>'));
      assert.ok(htmlContent.includes('fix/test'));
    });
  });
});