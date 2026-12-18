# Workspace Instructions (`nightshift-steward`)

- Runtime: Node.js 24 ESM (`package.json` has `"type": "module"`, tests run via `npm run test:coverage` using `node --test --test-isolation=none tests/*.test.mjs`).
- Dependencies already installed: `@future-agi/omega-core` `^1.5.0` (exports `agent`, `createOmega`, `defineWorkflow`, `AgentWorkflowRunner`, `CommandSubagentRunner`, `SubagentSupervisor`, `FileSubagentSessionStore`, `LocalSandbox`, `createShellSubagentProfile`, `ChatCompletionsCompatibleProvider`, `tool`, `agentStep`, `toolStep`, `inputStep`, `outputStep`), `c8` `^10.1.3`.
- Tool hygiene:
  - Always pass relative forward-slash paths (`src/...`, `tests/...`) to `write_file`, `apply_patch`, and `read_slice`.
  - When calling `read_slice`, pass ONLY `{ "path": "<file>" }` (never pass `pages`, `requests`, `line`, `limit`, or any `null` optional properties).
  - Never commit secrets or write API keys/tokens into any file inside this repository.
