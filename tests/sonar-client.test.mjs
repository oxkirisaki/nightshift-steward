import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createSonarClient } from "../src/sonar-client.mjs";

function makeClient(fetchImpl) {
  return createSonarClient({
    token: "my-token",
    organization: "my-org",
    projectKey: "my-project",
    fetchImpl,
  });
}

function captureFetch(handler) {
  return async (url, init) => await handler(url, init);
}

test("fetchOpenIssues sends correct query params and auth header", async (t) => {
  let capturedUrl, capturedHeaders;
  const client = makeClient(
    captureFetch((url, init) => {
      capturedUrl = url;
      capturedHeaders = init.headers;
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({
          issues: [
            {
              key: "ABC-1",
              rule: "S123",
              severity: "MAJOR",
              type: "BUG",
              component: "my-project:file.js",
              line: 10,
              message: "oops",
              effort: "5min",
              tags: ["bug"],
            },
          ],
        }),
      };
    })
  );

  const issues = await client.fetchOpenIssues({
    branch: "main",
    pullRequest: "PR-42",
    severities: "MAJOR",
    pageSize: 25,
  });

  assert.strictEqual(capturedHeaders.Authorization, "Basic bXktdG9rZW46");
  const u = new URL(capturedUrl);
  assert.strictEqual(u.pathname, "/api/issues/search");
  assert.strictEqual(u.searchParams.get("componentKeys"), "my-project");
  assert.strictEqual(u.searchParams.get("statuses"), "OPEN");
  assert.strictEqual(u.searchParams.get("resolved"), "false");
  assert.strictEqual(u.searchParams.get("branch"), "main");
  assert.strictEqual(u.searchParams.get("pullRequest"), "PR-42");
  assert.strictEqual(u.searchParams.get("severities"), "MAJOR");
  assert.strictEqual(u.searchParams.get("ps"), "25");
  assert.strictEqual(issues.length, 1);
  assert.deepStrictEqual(issues[0], {
    key: "ABC-1",
    rule: "S123",
    severity: "MAJOR",
    type: "BUG",
    component: "my-project:file.js",
    line: 10,
    message: "oops",
    effort: "5min",
    tags: ["bug"],
  });
});

test("fetchOpenIssues defaults pageSize to 50", async () => {
  let capturedUrl;
  const client = makeClient(
    captureFetch((url) => {
      capturedUrl = url;
      return { ok: true, status: 200, statusText: "OK", json: async () => ({ issues: [] }) };
    })
  );

  await client.fetchOpenIssues();
  const u = new URL(capturedUrl);
  assert.strictEqual(u.searchParams.get("ps"), "50");
});

test("fetchQualityGate returns passed true on OK", async () => {
  const client = makeClient(
    captureFetch(() => ({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => ({
        projectStatus: {
          status: "OK",
          conditions: [{ metric: "coverage", status: "OK", errorThreshold: "80" }],
        },
      }),
    }))
  );

  const result = await client.fetchQualityGate();
  assert.strictEqual(result.status, "OK");
  assert.strictEqual(result.passed, true);
  assert.strictEqual(result.conditions.length, 1);
});

test("fetchQualityGate returns passed false on ERROR", async () => {
  const client = makeClient(
    captureFetch(() => ({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => ({
        projectStatus: { status: "ERROR", conditions: [] },
      }),
    }))
  );

  const result = await client.fetchQualityGate();
  assert.strictEqual(result.status, "ERROR");
  assert.strictEqual(result.passed, false);
  assert.deepStrictEqual(result.conditions, []);
});

test("fetchQualityGate includes optional branch and pullRequest params", async () => {
  let capturedUrl;
  const client = makeClient(
    captureFetch((url) => {
      capturedUrl = url;
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({ projectStatus: { status: "OK", conditions: [] } }),
      };
    })
  );

  await client.fetchQualityGate({ branch: "develop", pullRequest: "PR-7" });
  const u = new URL(capturedUrl);
  assert.strictEqual(u.pathname, "/api/qualitygates/project_status");
  assert.strictEqual(u.searchParams.get("projectKey"), "my-project");
  assert.strictEqual(u.searchParams.get("branch"), "develop");
  assert.strictEqual(u.searchParams.get("pullRequest"), "PR-7");
});

test("fetchMetrics parses numeric and string measures cleanly", async () => {
  const client = makeClient(
    captureFetch(() => ({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => ({
        component: {
          measures: [
            { metric: "bugs", value: "5" },
            { metric: "coverage", value: "80.5" },
            { metric: "ncloc", value: 1234 },
            { metric: "reliability_rating", value: "A" },
            { metric: "duplicated_lines_density", value: "" },
          ],
        },
      }),
    }))
  );

  const result = await client.fetchMetrics({ branch: "main" });
  assert.strictEqual(result.bugs, 5);
  assert.strictEqual(result.coverage, 80.5);
  assert.strictEqual(result.ncloc, 1234);
  assert.strictEqual(result.reliability_rating, "A");
  assert.strictEqual(result.duplicated_lines_density, "");
  });

test("fetchMetrics includes component and optional branch params", async () => {
  let capturedUrl;
  const client = makeClient(
    captureFetch((url) => {
      capturedUrl = url;
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({ component: { measures: [] } }),
      };
    })
  );

  await client.fetchMetrics({ branch: "develop" });
  const u = new URL(capturedUrl);
  assert.strictEqual(u.pathname, "/api/measures/component");
  assert.strictEqual(u.searchParams.get("component"), "my-project");
  assert.strictEqual(u.searchParams.get("metricKeys").includes("bugs"), true);
  assert.strictEqual(u.searchParams.get("branch"), "develop");
});

test("fetchOpenIssues throws descriptive error on 401", async () => {
  const client = makeClient(
    captureFetch(() => ({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      text: async () => "Invalid token",
    }))
  );

  await assert.rejects(
    client.fetchOpenIssues(),
    (err) => err instanceof Error && /401/.test(err.message) && /Unauthorized/.test(err.message)
  );
});

test("fetchQualityGate throws descriptive error on 500", async () => {
  const client = makeClient(
    captureFetch(() => ({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
      text: async () => "boom",
    }))
  );

  await assert.rejects(
    client.fetchQualityGate(),
    (err) => err instanceof Error && /500/.test(err.message) && /Internal Server Error/.test(err.message)
  );
});
