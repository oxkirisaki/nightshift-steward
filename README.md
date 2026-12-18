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

# Run overnight remediation (default 6.5 hours, 50 tasks max)
node src/cli.mjs run [--hours 6.5] [--pace-sec 60] [--max-tasks 50] \
                     [--state-dir state] [--reports-dir reports] \
                     [--secrets <path>] [--run-id <custom>] \
                     [--offline] [--dry-run] [--backlog <path>]

# Generate morning report for a completed run
node src/cli.mjs report --run-id <runId> [--state-dir state] [--reports-dir reports]
```

### Key Flags

| Flag | Default | Description |
|------|---------|-------------|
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
OMEGA_STORE_KEY=omega_store   # defaults to this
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
6. **NVIDIA NIM Spend** — `$0.00` (local Tirion execution, no NIM API calls in current config)

---

## Built With & AI Disclosure

| Component | Role |
|-----------|------|
| **Tirion** (`tirion` CLI) | Code surgery agent — applies fixes via `SubagentSupervisor` + `CommandSubagentRunner` |
| **@future-agi/omega-core** `^1.5.0` | Multi-agent workflow orchestration (`defineWorkflow`, `AgentWorkflowRunner`, handoffs, crash-safe checkpoints) |
| **SonarQube Cloud** | Quality Gate, metrics, issue source of truth |
| **NVIDIA NIM** | Available model targets: `nvidia/nemotron-3-ultra-550b-a55b`, `nvidia/nemotron-3.5-super-vl-120b-a12b` (not used in default offline/local run) |
| **Antigravity Hub** | Orchestration layer for multi-agent coordination (planned/optional) |
| **Node.js 24 ESM** | Runtime (`"type": "module"`) |
| **c8** `^10.1.3` | Coverage instrumentation for `npm run test:coverage` |

> **AI Disclosure:** This repository uses Tirion (local CLI agent) and @future-agi/omega-core for autonomous workflow execution. No external LLM API keys are required for the default local execution path. NVIDIA NIM endpoints are configured as optional model providers but are **not called** unless explicitly enabled.

---

## License

MIT License — see [`LICENSE`](LICENSE) and `package.json` `"license": "MIT"`.