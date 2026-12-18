
const DEFAULT_BASE_URL = "https://sonarcloud.io";
const METRIC_KEYS =
  "bugs,vulnerabilities,code_smells,coverage,duplicated_lines_density,ncloc,reliability_rating,security_rating,sqale_rating";

function buildAuthHeader(token) {
  if (!token) return undefined;
  return `Basic ${Buffer.from(`${token}:`).toString("base64")}`;
}

function buildUrl(baseUrl, path, params) {
  const url = new URL(path, baseUrl);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.append(key, String(value));
    }
  }
  return url.toString();
}

async function fetchJson(fetchImpl, url, headers) {
  const res = await fetchImpl(url, { headers });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(
      `SonarQube request failed (${res.status} ${res.statusText}): ${body}`
    );
  }
  return res.json();
}

function normalizeIssue(issue) {
  return {
    key: issue.key,
    rule: issue.rule,
    severity: issue.severity,
    type: issue.type,
    component: issue.component,
    line: issue.line,
    message: issue.message,
    effort: issue.effort,
    tags: issue.tags,
  };
}

function parseMeasure(value) {
  if (value === undefined || value === null) return value;
  if (typeof value === "number") return value;
  const trimmed = String(value).trim();
  if (trimmed === "") return value;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : value;
}

/**
 * Creates a minimal SonarCloud/SonarQube REST client.
 *
 * @param {object} config
 * @param {string} config.token - SonarCloud token (Basic auth when non-empty)
 * @param {string} config.projectKey - project key
 * @param {string} [config.baseUrl="https://sonarcloud.io"]
 * @param {Function} [config.fetchImpl=fetch] - fetch-compatible function (injectable for tests)
 * @returns {{ fetchOpenIssues: Function, fetchQualityGate: Function, fetchMetrics: Function }}
 */
export function createSonarClient({
  token,
  projectKey,
  baseUrl = DEFAULT_BASE_URL,
  fetchImpl = fetch,
}) {
  if (!projectKey) {
    throw new Error("createSonarClient requires a projectKey");
  }

  const authHeader = buildAuthHeader(token);

  async function request(path, params) {
    const headers = {};
    if (authHeader) headers.Authorization = authHeader;
    return fetchJson(fetchImpl, buildUrl(baseUrl, path, params), headers);
  }

  /**
   * Fetch open issues for the project.
   * @param {object} [opts]
   * @param {string} [opts.branch]
   * @param {string} [opts.pullRequest]
   * @param {string} [opts.severities]
   * @param {number} [opts.pageSize=50]
   * @returns {Promise<Array<{key,rule,severity,type,component,line,message,effort,tags}>>}
   */
  async function fetchOpenIssues({
    branch,
    pullRequest,
    severities,
    pageSize = 50,
  } = {}) {
    const params = {
      componentKeys: projectKey,
      statuses: "OPEN",
      resolved: "false",
      ps: String(pageSize),
    };
    if (branch) params.branch = branch;
    if (pullRequest) params.pullRequest = pullRequest;
    if (severities) params.severities = severities;

    const data = await request("/api/issues/search", params);
    return (data.issues || []).map(normalizeIssue);
  }

  /**
   * Fetch the project quality gate status.
   * @param {object} [opts]
   * @param {string} [opts.branch]
   * @param {string} [opts.pullRequest]
   * @returns {Promise<{status,passed,conditions}>}
   */
  async function fetchQualityGate({ branch, pullRequest } = {}) {
    const params = { projectKey };
    if (branch) params.branch = branch;
    if (pullRequest) params.pullRequest = pullRequest;

    const data = await request("/api/qualitygates/project_status", params);
    const projectStatus = data.projectStatus || {};
    const status = projectStatus.status;
    return {
      status,
      passed: status === "OK",
      conditions: projectStatus.conditions || [],
    };
  }

  /**
   * Fetch project measures.
   * @param {object} [opts]
   * @param {string} [opts.branch]
   * @returns {Promise<object>} numeric/string map of metric -> value
   */
  async function fetchMetrics({ branch } = {}) {
    const params = {
      component: projectKey,
      metricKeys: METRIC_KEYS,
    };
    if (branch) params.branch = branch;

    const data = await request("/api/measures/component", params);
    const measures = (data.component && data.component.measures) || [];
    const result = {};
    for (const m of measures) {
      result[m.metric] = parseMeasure(m.value);
    }
    return result;
  }

  return { fetchOpenIssues, fetchQualityGate, fetchMetrics };
}
