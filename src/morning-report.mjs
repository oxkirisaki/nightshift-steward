/**
 * Morning Report Generator
 * Produces honest, crisp wake-up digests for nightshift steward runs.
 */

const fs = await import('fs');
const path = await import('path');

/**
 * Escapes HTML special characters to prevent injection.
 * @param {string} text - Text to escape
 * @returns {string} Escaped text safe for HTML insertion
 */
function escapeHtml(text) {
  if (text === null || text === undefined) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Computes summary totals from run state.
 * @param {Object} state - Run state containing tasks array
 * @param {Array} events - Event log array
 * @returns {Object} Summary with totals, failures, and metadata
 */
export function summarizeRunState(state, events = []) {
  const tasks = state?.tasks ?? [];
  
  const totals = {
    total: tasks.length,
    merged: 0,
    rejected: 0,
    blocked: 0,
    pending: 0,
    inProgress: 0,
    attempts: 0,
    resumptions: state?.resumptions !== undefined ? Number(state.resumptions) || 0 : 0,
    elapsedMinutes: 0,
    estimatedSpendUsd: 0.00
  };
  
  const failures = [];
  const hasStateResumptions = state?.resumptions !== undefined;
  
  for (const task of tasks) {
    const status = task.status ?? 'pending';
    totals.attempts += task.attempts ?? 1;
    if (!hasStateResumptions) {
      totals.resumptions += task.resumptions ?? 0;
    }
    
    switch (status) {
      case 'merged':
        totals.merged++;
        break;
      case 'rejected':
        totals.rejected++;
        failures.push({
          key: task.key ?? 'unknown',
          rule: task.rejectionRule ?? task.rule ?? 'unknown',
          status: 'rejected',
          error: task.error ?? 'SonarQube quality gate failure'
        });
        break;
      case 'blocked':
        totals.blocked++;
        failures.push({
          key: task.key ?? 'unknown',
          rule: task.blockedRule ?? task.rule ?? 'unknown',
          status: 'blocked',
          error: task.error ?? 'Blocked by dependency or policy'
        });
        break;
      case 'pending':
        totals.pending++;
        break;
      case 'inProgress':
      case 'in-progress':
      case 'in_progress':
        totals.inProgress++;
        break;
      default:
        totals.pending++;
    }
  }
  
  // Calculate elapsed minutes from events if available
  if (events.length > 0) {
    const timestamps = events
      .map(e => e.ts ?? e.timestamp ?? e.time)
      .filter(Boolean)
      .map(t => new Date(t).getTime())
      .filter(t => !Number.isNaN(t))
      .sort((a, b) => a - b);
    
    if (timestamps.length >= 2) {
      totals.elapsedMinutes = Math.round((timestamps[timestamps.length - 1] - timestamps[0]) / 60000);
    } else if (state?.startedAt) {
      // Fallback to state timestamps if events don't have enough timestamps
      const start = new Date(state.startedAt).getTime();
      const end = state.finishedAt ? new Date(state.finishedAt).getTime() : (state.updatedAt ? new Date(state.updatedAt).getTime() : Date.now());
      if (!Number.isNaN(start) && !Number.isNaN(end) && end > start) {
        totals.elapsedMinutes = Math.round((end - start) / 60000);
      }
    }
  }
  
  return { totals, failures, events };
}

/**
 * Builds a Markdown morning report.
 * @param {Object} params - Parameters
 * @param {Object} params.state - Run state
 * @param {Array} params.events - Event log
 * @returns {string} Markdown report
 */
export function buildMorningReportMarkdown({ state, events = [] }) {
  const { totals, failures } = summarizeRunState(state, events);
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
  
  const lines = [];
  
  // Header
  lines.push('# Good Morning ☀️');
  lines.push('');
  lines.push(`Run completed: ${now}`);
  lines.push('');
  
  // KPI Summary
  lines.push('## Pull-the-Plug Recovery Stats');
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('|--------|-------|');
  lines.push(`| Merged Fixes | ${totals.merged} |`);
  lines.push(`| Pull-the-Plug Resumptions | ${totals.resumptions} |`);
  lines.push(`| Total Attempts | ${totals.attempts} |`);
  lines.push(`| Elapsed Minutes | ${totals.elapsedMinutes} |`);
  lines.push(`| Estimated NIM Cost | $${totals.estimatedSpendUsd.toFixed(2)} |`);
  lines.push('');
  
  // SonarQube Metrics (placeholder - would come from state.sonarBefore/after)
  const sonarBefore = state?.metricsBefore ?? state?.sonarBefore ?? {};
  const sonarAfter = state?.metricsAfter ?? state?.sonarAfter ?? {};
  
  lines.push('## Before vs After SonarQube Cloud Metrics');
  lines.push('');
  lines.push('| Metric | Before | After | Δ |');
  lines.push('|--------|--------|-------|---|');
  
  const sonarMetrics = [
    { key: 'bugs', label: 'Bugs' },
    { key: 'vulnerabilities', label: 'Vulnerabilities' },
    { key: 'code_smells', label: 'Code Smells' },
    { key: 'coverage', label: 'Coverage %' },
    { key: 'duplicated_lines_density', label: 'Duplication %' }
  ];
  
  for (const m of sonarMetrics) {
    const before = sonarBefore[m.key] ?? '—';
    const after = sonarAfter[m.key] ?? '—';
    let delta = '—';
    if (typeof before === 'number' && typeof after === 'number') {
      const diff = Number((after - before).toFixed(1));
      delta = diff > 0 ? `+${diff}` : diff < 0 ? `${diff}` : '0';
    }
    lines.push(`| ${m.label} | ${before} | ${after} | ${delta} |`);
  }
  lines.push('');
  
  // Merged Fixes
  if (totals.merged > 0) {
    lines.push('## Merged Fixes');
    lines.push('');
    lines.push('| Branch | Commit SHA | Task Key |');
    lines.push('|--------|------------|----------|');
    
    for (const task of (state?.tasks ?? [])) {
      if (task.status === 'merged') {
        lines.push(`| ${escapeHtml(task.branch ?? '—')} | ${escapeHtml(task.commitSha?.slice(0, 8) ?? '—')} | ${escapeHtml(task.key ?? '—')} |`);
      }
    }
    lines.push('');
  }
  
  // Honest Failures
  if (failures.length > 0) {
    lines.push('## What Went Wrong / Rejected by SonarQube');
    lines.push('');
    lines.push('| Task Key | Rule | Status | Error |');
    lines.push('|----------|------|--------|-------|');
    
    for (const f of failures) {
      const safeKey = escapeHtml(f.key).replace(/\r?\n/g, ' ').replace(/\|/g, '/');
      const safeRule = escapeHtml(f.rule).replace(/\r?\n/g, ' ').replace(/\|/g, '/');
      const safeStatus = escapeHtml(f.status).replace(/\r?\n/g, ' ').replace(/\|/g, '/');
      const safeError = escapeHtml(f.error).replace(/\r?\n/g, ' ').replace(/\|/g, '/');
      lines.push(`| ${safeKey} | ${safeRule} | ${safeStatus} | ${safeError} |`);
    }
    lines.push('');
  } else if (totals.total > 0) {
    lines.push('## What Went Wrong / Rejected by SonarQube');
    lines.push('');
    lines.push('_No failures. All tasks merged cleanly._');
    lines.push('');
  }
  
  // Run Metadata
  lines.push('---');
  lines.push('## Run Metadata');
  lines.push('');
  lines.push(`- **Total Tasks**: ${totals.total}`);
  lines.push(`- **Merged**: ${totals.merged}`);
  lines.push(`- **Rejected**: ${totals.rejected}`);
  lines.push(`- **Blocked**: ${totals.blocked}`);
  lines.push(`- **Pending**: ${totals.pending}`);
  lines.push(`- **In Progress**: ${totals.inProgress}`);
  lines.push(`- **Total Attempts**: ${totals.attempts}`);
  lines.push(`- **Pull-the-Plug Resumptions**: ${totals.resumptions}`);
  lines.push(`- **Elapsed Minutes**: ${totals.elapsedMinutes}`);
  lines.push(`- **Estimated NIM Cost**: $${totals.estimatedSpendUsd.toFixed(2)}`);
  lines.push(`- **Events Recorded**: ${events.length}`);
  lines.push('');
  
  return lines.join('\n');
}

/**
 * Builds a self-contained HTML morning report.
 * @param {Object} params - Parameters
 * @param {Object} params.state - Run state
 * @param {Array} params.events - Event log
 * @returns {string} HTML report
 */
export function buildMorningReportHtml({ state, events = [] }) {
  const { totals, failures } = summarizeRunState(state, events);
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const sonarBefore = state?.metricsBefore ?? state?.sonarBefore ?? {};
  const sonarAfter = state?.metricsAfter ?? state?.sonarAfter ?? {};
  
  let html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Morning Report - ${escapeHtml(now)}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
      background: #0b1015;
      color: #e8eaed;
      line-height: 1.6;
      min-height: 100vh;
      padding: 2rem 1rem;
    }
    .container { max-width: 1000px; margin: 0 auto; }
    h1 { color: #ffb800; font-size: 2.5rem; margin-bottom: 0.5rem; }
    h2 { color: #00d4aa; font-size: 1.5rem; margin: 2rem 0 1rem; border-bottom: 1px solid #1e2a38; padding-bottom: 0.5rem; }
    h3 { color: #ffb800; font-size: 1.1rem; margin: 1.5rem 0 0.5rem; }
    .subtitle { color: #8a9ba8; margin-bottom: 2rem; }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 1rem;
      margin-bottom: 2rem;
    }
    .kpi-card {
      background: #131b24;
      border: 1px solid #1e2a38;
      border-radius: 8px;
      padding: 1.25rem;
    }
    .kpi-label { color: #8a9ba8; font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.05em; }
    .kpi-value { color: #ffb800; font-size: 2rem; font-weight: 600; margin-top: 0.25rem; }
    .kpi-value.green { color: #00d4aa; }
    .kpi-value.red { color: #ff6b6b; }
    .pill {
      display: inline-block;
      padding: 0.25rem 0.6rem;
      border-radius: 999px;
      font-size: 0.75rem;
      font-weight: 600;
      text-transform: uppercase;
    }
    .pill-merged { background: #00d4aa22; color: #00d4aa; border: 1px solid #00d4aa44; }
    .pill-rejected { background: #ff6b6b22; color: #ff6b6b; border: 1px solid #ff6b6b44; }
    .pill-blocked { background: #ffb80022; color: #ffb800; border: 1px solid #ffb80044; }
    .pill-pending { background: #8a9ba822; color: #8a9ba8; border: 1px solid #8a9ba844; }
    table { width: 100%; border-collapse: collapse; margin: 1rem 0; background: #131b24; border-radius: 8px; overflow: hidden; }
    th, td { padding: 0.75rem 1rem; text-align: left; border-bottom: 1px solid #1e2a38; }
    th { background: #0d141c; color: #8a9ba8; font-weight: 600; font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.05em; }
    tr:last-child td { border-bottom: none; }
    tr:hover td { background: #16202b; }
    .failure-box {
      background: #2a0d0d;
      border: 1px solid #4a1a1a;
      border-radius: 8px;
      padding: 1.5rem;
      margin: 1.5rem 0;
    }
    .failure-box h3 { color: #ff6b6b; margin-top: 0; }
    .timeline { list-style: none; }
    .timeline li {
      padding: 0.75rem 1rem;
      background: #131b24;
      border: 1px solid #1e2a38;
      border-radius: 6px;
      margin-bottom: 0.5rem;
      display: flex;
      gap: 1rem;
      align-items: flex-start;
    }
    .timeline-time { color: #8a9ba8; font-size: 0.85rem; white-space: nowrap; min-width: 80px; }
    .timeline-event { color: #e8eaed; }
    .sonar-comparison {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
      gap: 1rem;
      margin: 1rem 0;
    }
    .sonar-card {
      background: #131b24;
      border: 1px solid #1e2a38;
      border-radius: 8px;
      padding: 1rem;
    }
    .sonar-metric { display: flex; justify-content: space-between; padding: 0.5rem 0; border-bottom: 1px solid #1e2a38; }
    .sonar-metric:last-child { border-bottom: none; }
    .sonar-label { color: #8a9ba8; }
    .sonar-before { color: #ff6b6b; }
    .sonar-after { color: #00d4aa; }
    .sonar-delta.positive { color: #ff6b6b; }
    .sonar-delta.negative { color: #00d4aa; }
    .sonar-delta.neutral { color: #8a9ba8; }
    .metadata { font-size: 0.9rem; color: #8a9ba8; }
    .metadata strong { color: #e8eaed; }
    hr { border: none; border-top: 1px solid #1e2a38; margin: 2rem 0; }
    code { background: #0d141c; padding: 0.15rem 0.4rem; border-radius: 4px; font-size: 0.9em; color: #ffb800; }
  </style>
</head>
<body>
  <div class="container">
    <h1>Good Morning ☀️</h1>
    <p class="subtitle">Run completed: ${escapeHtml(now)}</p>
    
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">Merged Fixes</div>
        <div class="kpi-value green">${totals.merged}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${state?.finalQualityGate ? 'Final Main Gate' : 'Sonar Quality Gate'}</div>
        <div class="kpi-value ${state?.finalQualityGate ? (state.finalQualityGate === 'OK' ? 'green' : 'red') : (totals.rejected === 0 ? 'green' : 'red')}">${state?.finalQualityGate ? (state.finalQualityGate === 'OK' ? 'Passed' : 'Failed') : (totals.rejected === 0 ? 'Passed' : 'Failed')}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Pull-the-Plug Resumptions</div>
        <div class="kpi-value">${totals.resumptions}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Cost</div>
        <div class="kpi-value">$${totals.estimatedSpendUsd.toFixed(2)}</div>
      </div>
    </div>
    
    <h2>Before vs After SonarQube Metrics</h2>
    <div class="sonar-comparison">`;

  const sonarMetrics = [
    { key: 'bugs', label: 'Bugs', higherIsBetter: false },
    { key: 'vulnerabilities', label: 'Vulnerabilities', higherIsBetter: false },
    { key: 'code_smells', label: 'Code Smells', higherIsBetter: false },
    { key: 'coverage', label: 'Coverage %', higherIsBetter: true },
    { key: 'duplicated_lines_density', label: 'Duplication %', higherIsBetter: false }
  ];
  
  for (const m of sonarMetrics) {
    const before = sonarBefore[m.key] ?? '—';
    const after = sonarAfter[m.key] ?? '—';
    let delta = '—';
    let deltaClass = 'neutral';
    if (typeof before === 'number' && typeof after === 'number') {
      const diff = Number((after - before).toFixed(1));
      delta = diff > 0 ? `+${diff}` : diff < 0 ? `${diff}` : '0';
      if (diff !== 0) {
        const improved = m.higherIsBetter ? diff > 0 : diff < 0;
        deltaClass = improved ? 'negative' : 'positive';
      }
    }
    html += `
      <div class="sonar-card">
        <h3>${escapeHtml(m.label)}</h3>
        <div class="sonar-metric">
          <span class="sonar-label">Before</span>
          <span class="sonar-before">${escapeHtml(String(before))}</span>
        </div>
        <div class="sonar-metric">
          <span class="sonar-label">After</span>
          <span class="sonar-after">${escapeHtml(String(after))}</span>
        </div>
        <div class="sonar-metric">
          <span class="sonar-label">Δ</span>
          <span class="sonar-delta ${deltaClass}">${escapeHtml(delta)}</span>
        </div>
      </div>`;
  }
  
  html += `
    </div>
    
    <h2>Fix &amp; Rejection Ledger</h2>
    <table>
      <thead>
        <tr>
          <th>Branch</th>
          <th>Commit SHA</th>
          <th>Task Key</th>
          <th>Status</th>
        </tr>
      </thead>
      <tbody>`;
  
  for (const task of (state?.tasks ?? [])) {
    const status = task.status ?? 'pending';
    let pillClass = 'pill-pending';
    if (status === 'merged') pillClass = 'pill-merged';
    else if (status === 'rejected') pillClass = 'pill-rejected';
    else if (status === 'blocked') pillClass = 'pill-blocked';
    
    html += `
        <tr>
          <td>${escapeHtml(task.branch ?? '—')}</td>
          <td><code>${escapeHtml(task.commitSha?.slice(0, 8) ?? '—')}</code></td>
          <td>${escapeHtml(task.key ?? '—')}</td>
          <td><span class="pill ${pillClass}">${escapeHtml(status)}</span></td>
        </tr>`;
  }
  
  html += `
      </tbody>
    </table>`;
  
  if (failures.length > 0) {
    html += `
    <div class="failure-box">
      <h3>⚠️ Honest Failure Analysis</h3>
      <table>
        <thead>
          <tr>
            <th>Task Key</th>
            <th>Rule</th>
            <th>Status</th>
            <th>Error</th>
          </tr>
        </thead>
        <tbody>`;
    
    for (const f of failures) {
      html += `
          <tr>
            <td>${escapeHtml(f.key)}</td>
            <td>${escapeHtml(f.rule)}</td>
            <td><span class="pill ${f.status === 'rejected' ? 'pill-rejected' : 'pill-blocked'}">${escapeHtml(f.status)}</span></td>
            <td>${escapeHtml(f.error)}</td>
          </tr>`;
    }
    
    html += `
        </tbody>
      </table>
    </div>`;
  }
  
  if (events.length > 0) {
    html += `
    <h2>Recent Timeline</h2>
    <ul class="timeline">`;
    
    for (const event of events.slice(-20)) {
      const time = event.ts ?? event.timestamp ?? event.time ?? '';
      const formattedTime = time ? new Date(time).toLocaleTimeString() : '';
      html += `
      <li>
        <span class="timeline-time">${escapeHtml(formattedTime)}</span>
        <span class="timeline-event">${escapeHtml(event.message ?? event.type ?? JSON.stringify(event))}</span>
      </li>`;
    }
    
    html += `
    </ul>`;
  }
  
  html += `
    <hr>
    <h2>Run Metadata</h2>
    <div class="metadata">
      <p><strong>Total Tasks:</strong> ${totals.total}</p>
      <p><strong>Merged:</strong> ${totals.merged}</p>
      <p><strong>Rejected:</strong> ${totals.rejected}</p>
      <p><strong>Blocked:</strong> ${totals.blocked}</p>
      <p><strong>Pending:</strong> ${totals.pending}</p>
      <p><strong>In Progress:</strong> ${totals.inProgress}</p>
      <p><strong>Total Attempts:</strong> ${totals.attempts}</p>
      <p><strong>Pull-the-Plug Resumptions:</strong> ${totals.resumptions}</p>
      <p><strong>Elapsed Minutes:</strong> ${totals.elapsedMinutes}</p>
      <p><strong>Estimated NIM Cost:</strong> $${totals.estimatedSpendUsd.toFixed(2)}</p>
      <p><strong>Events Recorded:</strong> ${events.length}</p>
    </div>
  </div>
</body>
</html>`;
  
  return html;
}

/**
 * Writes both Markdown and HTML morning reports to disk.
 * @param {Object} params - Parameters
 * @param {Object} params.state - Run state
 * @param {Array} params.events - Event log
 * @param {string} params.outDir - Output directory
 * @returns {Promise<Object>} Paths and summary
 */
export async function writeMorningReports({ state, events = [], outDir }) {
  const markdown = buildMorningReportMarkdown({ state, events });
  const html = buildMorningReportHtml({ state, events });
  const { totals } = summarizeRunState(state, events);
  
  await fs.promises.mkdir(outDir, { recursive: true });
  
  const mdPath = path.join(outDir, 'morning-report.md');
  const htmlPath = path.join(outDir, 'morning-report.html');
  
  await fs.promises.writeFile(mdPath, markdown, 'utf8');
  await fs.promises.writeFile(htmlPath, html, 'utf8');
  
  return {
    mdPath,
    htmlPath,
    summary: {
      merged: totals.merged,
      rejected: totals.rejected,
      blocked: totals.blocked,
      resumptions: totals.resumptions,
      elapsedMinutes: totals.elapsedMinutes,
      estimatedSpendUsd: totals.estimatedSpendUsd
    }
  };
}