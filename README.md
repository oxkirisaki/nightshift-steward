# Night Shift Steward (`nightshift-steward`)

**Autonomous overnight codebase remediation & SonarQube Quality Gate steward built with Tirion and @future-agi/omega-core.**

---

## Architecture & BEST Integration Diagram

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         NIGHT SHIFT STEWARD PIPELINE                        │
└─────────────────────────────────────────────────────────────────────────────┘

  SonarQube Cloud                                                        Git Remote
       │                                                                       │
       ▼                                                                       │
  ┌─────────┐    Quality Gate / Metrics / Issues                              │
  │  Scan   │ ◄──────────────────────────────────────────────────────────────┘
  └────┬────┘
       │ fetchQualityGate(), fetchMetrics(), fetchOpenIssues()
       ▼
  ┌──────────────────────────────────────────────────────────────────────┐
  │                    OMEGA MULTI-AGENT HANDOFFS                        │
  │  (defineWorkflow → AgentWorkflowRunner → crash-safe checkpoints)     │
  └────────────────────────────┬─────────────────────────────────────────┘
                               │
         ┌─────────────────────┼─────────────────────┐
         ▼                     ▼                     ▼
   ┌───────────┐         ┌───────────┐         ┌───────────┐
   │ sonar-    │         │ triage-   │         │ tirion-   │
   │ scout     │  ──►    │ planner   │  ──►    │ surgeon   │
   └───────────┘         └───────────┘         └─────┬─────┘
                                                     │
                                                     ▼
                                            ┌───────────────┐
                                            │   gate-       │
                                            │   auditor     │
                                            └───────┬───────┘
                                                    │
                 ┌──────────────────────────────────┼──────────────────────────────────┐
                 ▼                                  ▼                                  ▼
        ┌───────────────┐                  ┌───────────────┐                  ┌───────────────┐
        │ Tirion        │                  │ npm run       │                  │ SonarQube     │
        │ (tirion       │                  │ test:coverage │                  │ Cloud Scan    │
        │  --prompt)    │                  │ + lint        │                  │ Quality Gate  │
        │ via           │                  └───────┬───────┘                  └───────┬───────┘
        │ Subagent      │                          │                              │
        │ Supervisor    │                          │                              │
        └───────┬───────┘                          │                              │
                │                                  │                              │
                └──────────────────────────────────┼──────────────────────────────┘
                                                   ▼
                                        ┌─────────────────────┐
                                        │   MERGE ONLY WHEN   │
                                        │   BOTH PASS ✅      │
                                        └─────────────────────┘
```

### Agent Roles (Omega Workflow)

| Agent | Role | Omega Step |
|-------|------|------------|
| **sonar-scout** | Fetches Quality Gate status, project metrics, and open issues from SonarQube Cloud | `toolStep` → `createSonarClient` |
| **triage-planner** | Prioritizes issues by severity, builds executable task list (`buildTasksFromSonarIssues`) | `toolStep` → `buildTasksFromSonarIssues` |
| **tirion-surgeon** | Executes remediation via `tirion --prompt` using `SubagentSupervisor` + `CommandSubagentRunner` | `agentStep` → `runTirionTask` |
| **gate-auditor** | Re-scans SonarQube after fix, verifies Quality Gate passes, decides merge/reject | `toolStep` → `sonarClient.fetchQualityGate` |

---

## Verified Results & Public Evidence

All sanitized verification artifacts from the real **7h 09m (`429 min`)** unattended run (`shift-dec19`, `$0.00` NVIDIA NIM spend, `173` timestamped events) and final `main` scan are committed under [`evidence/`](evidence/):

- **Live SonarCloud Overview:** [oxkirisaki/nightshift-steward](https://sonarcloud.io/project/overview?id=oxkirisaki_nightshift-steward)
- **Morning Report:** [`evidence/morning-report.html`](evidence/morning-report.html) · [`evidence/morning-report.md`](evidence/morning-report.md)
- **Sanitized 7h 09m Run Log:** [`evidence/shift-dec19-summary.jsonl`](evidence/shift-dec19-summary.jsonl) (`4` PRs merged: `#2`, `#3`, `#6`, `#7`; `6` honest rejections including transient network/DNS errors, `local_tests_failed`, and `sonar_gate_ERROR`)
- **Pull-the-Plug (`SIGKILL`) Proofs:**
  - Task-level `in_progress` crash/resume: [`evidence/pull-the-plug-proof.json`](evidence/pull-the-plug-proof.json) (`killResult.signal: "SIGKILL"`, `resumptions: 1`, `executionOrder: ["crash:PT-1", "crash:PT-2", "resume:PT-2"]`, `repeatedPT1OnResume: false`)
  - Real OS CLI `SIGKILL` & resume on external `--target` repo: [`evidence/real-cli-pull-the-plug-proof.json`](evidence/real-cli-pull-the-plug-proof.json) (`killResult.signal: "SIGKILL"`, `afterResumeResumptions: 1`, `morningReportResumptionLine: "| Pull-the-Plug Resumptions | 1 |"`, `repeatedEXT1OnResume: false`, zero duplicate lifecycle events)

### SonarQube Cloud Metrics (`main` — Transparent Timeline)

> **Honesty note:** At the end of the unattended `7h 09m` run (`shift-dec19`), SonarQube Cloud was still `ERROR` (`7→3` vulns, `4→3` smells, `4.5%` dup, `Pull-the-Plug Resumptions: 0` because that run did not crash). Subsequent cleanup/refactor/test passes (`e8fda69`, `53be393`, plus report/CLI hardening) drove `main` to **`OK` (`Passed`), `0` issues, `0.0%` duplication, and `A/A/A/A` ratings**.

| Metric | Run Baseline (`shift-dec19`) | After Run (`shift-dec19`) | Final `main` (Verified CI) |
| :--- | :---: | :---: | :---: |
| **Quality Gate** | `ERROR` | `ERROR` | **`OK` (`Passed`)** |
| **Vulnerabilities** | `7` | `3` (`-4`) | **`0` (Rating A)** |
| **Bugs** | `0` | `0` | **`0` (Rating A)** |
| **Code Smells** | `4` | `3` (`-1`) | **`0` (Rating A)** |
| **Coverage** | `77.3%` | `79.2%` (`+1.9%`) | **`86.9%` SonarCloud · `88.95%` local (`176/176` tests)** |
| **Duplication** | `4.5%` | `4.5%` | **`0.0%`** |

### Independent External Target Repo Proof (`--target`)

`nightshift-steward` was executed live against a separate public repository — [`oxkirisaki/webhook-guard-target`](https://github.com/oxkirisaki/webhook-guard-target) (zero-dependency Node.js 24 webhook HMAC verifier, replay guard & rate limiter; [live SonarCloud](https://sonarcloud.io/project/overview?id=oxkirisaki_webhook-guard-target)) — using `--target`, real SonarCloud issue discovery, 4-agent Omega handoffs, free-tier Tirion patches (`nvidia/nemotron-3-ultra-550b-a55b`, `$0.00`), and GitHub PR Quality Gate checks:

| Metric (`oxkirisaki/webhook-guard-target`) | Baseline (`37d5a85`) | After Auto-Merged PR #1 (`f298ea1`) | Final `main` (`505dce0`) |
| :--- | :---: | :---: | :---: |
| **Quality Gate** | `NONE` | `OK` (`Passed`) | **`OK` (`Passed`)** |
| **Vulnerabilities** | `2` (`S2245`, Rating **C**) | `1` (Rating **C**) | **`0` (Rating A)** |
| **Bugs** | `0` | `0` | **`0` (Rating A)** |
| **Code Smells** | `0` | `0` | **`0` (Rating A)** |
| **Coverage** | `36.9%` | `66.2%` (`+29.3%`) | **`98.4%` (`+61.5%`)** |
| **Duplication** | `0.0%` | `0.0%` | **`0.0%`** |

- **PR #1 (`replay-guard.mjs`):** auto-opened & auto-merged by `nightshift-steward` (`Math.random()` → `crypto.randomUUID()`, `100%` line cov, Sonar PR gate `OK`).
- **PR #3 (`signature.mjs`):** authored by Tirion during `webhook-guard-live` (`randomBytes`, `timingSafeEqual`, strict `===`, `47/47` tests, Sonar PR gate `OK`), merged cleanly after a transient ISP DNS error interrupted `gh pr merge 3`. PR #2 was closed as superseded by PR #3.
- **PR #4 (`rate-limiter.mjs`):** authored by Tirion during `webhook-guard-live` (strict `===`/`!==`, non-mutating sort, `+263`-line test suite, Sonar PR gate `OK`), pushed & merged cleanly after a transient DNS error interrupted `git push`.
- **Systemic fix shipped from this live run:** added `isTransientNetworkError()` + `3×` retry backoff to `execCommand()` in `src/omega-steward.mjs`.
- **Artifacts:** [`evidence/webhook-guard-cross-repo-proof.json`](evidence/webhook-guard-cross-repo-proof.json) · [`evidence/webhook-guard-morning-report.md`](evidence/webhook-guard-morning-report.md) · [`evidence/webhook-guard-cross-repo-summary.jsonl`](evidence/webhook-guard-cross-repo-summary.jsonl)

![Webhook Guard External Target SonarCloud Passed](evidence/webhook-guard-sonarcloud.png)

### Screenshots

![SonarCloud Quality Gate Passed](evidence/sonarcloud-quality-gate.png)

![Morning Report Preview](evidence/morning-report-preview.png)

---

## Pull-the-Plug Crash Safety

Night Shift Steward is designed to survive **hard power loss, SIGKILL, or process crash** at any point:

| Mechanism | File | Purpose |
|-----------|------|---------|
| **Atomic state checkpoint** | `state/<runId>.json` | `saveStateAtomic()` writes to temp file + `fs.rename()` — never partial |
| **Timestamped event log** | `runs/<runId>.jsonl` | `appendRunEvent()` appends JSONL lines; each event has `type`, `ts`, `taskKey`, `runId` |
| **Task status machine** | `state/tasks[]` | `pending → in_progress → merged \| rejected \| dry_run` |
| **Resume on restart** | `createOrResumeRun()` | Loads latest state, **skips any task with `status === "merged"` or `"rejected"`**, claims next `pending` |
| **Idempotent git operations** | `execGit()` | Branch per task (`nightshift/<taskKey>`), PR merge only once |

**Recovery flow:**
```
Interrupted run (in_progress task) 
    │
    ▼
Next `node src/cli.mjs run --run-id <same>` or fresh run
    │
    ▼
createOrResumeRun() loads state/<runId>.json
    │
    ├── tasks with status "merged"  ──► SKIPPED (already done)
    ├── tasks with status "rejected" ──► SKIPPED (explicitly rejected)
    └── tasks with status "in_progress" ──► RE-QUEUED as "pending"
    │
    ▼
Continues from next pending task — zero duplicate merges
```

---

## Commands & Usage

```bash
# Install deps
npm install

# Run unit tests (with coverage)
npm test
npm run test:coverage

# Scan SonarQube project (Quality Gate + metrics + top issues)
node src/cli.mjs scan [--secrets <path>] [--branch main]

# Run overnight remediation against any target repo (default: current directory)
node src/cli.mjs run [--target /path/to/repo] [--hours 6.5] [--pace-sec 60] [--max-tasks 50] \
                     [--state-dir state] [--reports-dir reports] \
                     [--secrets <path>] [--run-id <custom>] \
                     [--offline] [--dry-run] [--backlog <path>]

# Generate morning report for a completed run
node src/cli.mjs report --run-id <runId> [--state-dir state] [--reports-dir reports]
```

### Key Flags

| Flag | Default | Description |
|------|---------|-------------|
| `--target` | `process.cwd()` | External target repository path for `git`, `gh`, and `npm run test:coverage` |
| `--hours` | `6.5` | Maximum run time (hours) |
| `--pace-sec` | `60` | Seconds to wait between tasks |
| `--max-tasks` | `50` | Hard cap on tasks this run |
| `--offline` | `false` | Use `--backlog` JSON instead of live SonarQube |
| `--dry-run` | `false` | Plan only, no git/Tirion calls |
| `--secrets` | `~/.nightshift_secrets` | Path to secrets file (see below) |

### Secrets File (`~/.nightshift_secrets` or custom path)

```bash
# Required
SONAR_PROJECT_KEY=your-project-key
SONAR_TOKEN=your-sonar-token

# Optional
SONAR_ORG=your-org
OMEGA_STORE_KEY=<64-hex-or-32-byte-base64>   # defaults to SHA-256 derived 64-hex key
NVIDIA_API_KEY_1=nvapi-...
NVIDIA_API_KEY_2=nvapi-...
```

---

## Morning Report

After each run (or via `report` command), two artifacts are written to `reports/`:

| File | Content |
|------|---------|
| `morning-report.md` | Markdown for human/Slack/email |
| `morning-report.html` | Styled HTML with collapsible sections |

### Report Sections

1. **Run Summary** — runId, start/end, duration, status
2. **Merged Fixes** — table of taskKey, issue rule, component, PR link
3. **SonarQube Before vs After** — metrics table (bugs, vulnerabilities, code smells, coverage, duplicated lines)
4. **Pull-the-Plug Recovery Stats** — interrupted runs resumed, tasks skipped (already merged/rejected), tasks re-queued
5. **Honest Failures & Rejections** — tasks that hit `rejected` with reason
6. **NVIDIA NIM Spend** — `$0.00` (free-tier NVIDIA NIM keys rotated across `nvidia` / `nvidia2` profiles)

---

## Built With & AI Disclosure

| Component | Role |
|-----------|------|
| **Tirion** (`tirion` CLI) | Code surgery agent — applies fixes via `SubagentSupervisor` + `CommandSubagentRunner` |
| **@future-agi/omega-core** `^1.5.0` | Multi-agent workflow orchestration (`createOmega` handoffs, `defineWorkflow`, `AgentWorkflowRunner`, crash-safe checkpoints) |
| **SonarQube Cloud** | Quality Gate, PR decoration, metrics, issue source of truth (GitHub Action `v6`) |
| **NVIDIA NIM** | Live free-tier inference (`nvidia/nemotron-3-ultra-550b-a55b` primary, rotated across 2 API key profiles) |
| **Antigravity Hub** | Strategic coordination, audit, and evidence packaging |
| **Node.js 24 ESM** | Runtime (`"type": "module"`) |
| **c8** `^10.1.3` | Coverage instrumentation for `npm run test:coverage` |

> **AI Disclosure:** Core modules, unit tests, target modules, and automated PR remediations were built primarily with **Tirion** and **@future-agi/omega-core** using free-tier **NVIDIA NIM** keys (`$0.00` spend), with **Antigravity** acting as the orchestrator/reviewer. All run logs and SonarCloud scans are real and unedited; sensitive tokens are kept strictly outside the repository (`0` secret leaks verified).

---

## License

MIT License — see [`LICENSE`](LICENSE) and `package.json` `"license": "MIT"`.