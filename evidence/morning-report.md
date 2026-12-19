# Good Morning ☀️

Run completed: 2026-12-19 12:20:23

## Pull-the-Plug Recovery Stats

| Metric | Value |
|--------|-------|
| Merged Fixes | 4 |
| Pull-the-Plug Resumptions | 0 |
| Total Attempts | 10 |
| Elapsed Minutes | 429 |
| Estimated NIM Cost | $0.00 |

## Before vs After SonarQube Cloud Metrics

| Metric | Before | After | Δ |
|--------|--------|-------|---|
| Bugs | 0 | 0 | 0 |
| Vulnerabilities | 7 | 3 | -4 |
| Code Smells | 4 | 3 | -1 |
| Coverage % | 77.3 | 79.2 | +1.9 |
| Duplication % | 4.5 | 4.5 | 0 |

## Merged Fixes

| Branch | Commit SHA | Task Key |
|--------|------------|----------|
| nightshift/fix-aakliaith1jzqelm9jvv | 77850885 | AaKLIaith1JzQELM9JVV |
| nightshift/fix-aakliahih1jzqelm9jvr | 595d1fe9 | AaKLIahih1JzQELM9JVR |
| nightshift/fix-aakliaiyh1jzqelm9jvw | c6ebc0a5 | AaKLIaiyh1JzQELM9JVW |
| nightshift/fix-finops-ledger-tests | 4a24a6ef | finops-ledger-tests |

## What Went Wrong / Rejected by SonarQube

| Task Key | Rule | Status | Error |
|----------|------|--------|-------|
| AaKLIai2h1JzQELM9JVX | javascript:S2245 | rejected | gh pr merge 4 --merge --delete-branch failed: error connecting to api.github.com check your internet connection or https://githubstatus.com  |
| AaKLJJ1MInGw9lhERrmu | javascript:S2245 | rejected | local_tests_failed |
| finops-parser-fix | nightshift:clean-code | rejected | local_tests_failed |
| finops-alerts-fix | nightshift:cognitive-complexity | rejected | git push -u origin nightshift/fix-finops-alerts-fix failed: fatal: unable to access &#39;https://github.com/oxkirisaki/nightshift-steward.git/&#39;: Could not resolve host: github.com  |
| cli-coverage-boost | nightshift:coverage-gate | rejected | local_tests_failed |
| duplication-polish | nightshift:duplication-audit | rejected | sonar_gate_ERROR |

---
## Run Metadata

- **Total Tasks**: 10
- **Merged**: 4
- **Rejected**: 6
- **Blocked**: 0
- **Pending**: 0
- **In Progress**: 0
- **Total Attempts**: 10
- **Pull-the-Plug Resumptions**: 0
- **Elapsed Minutes**: 429
- **Estimated NIM Cost**: $0.00
- **Events Recorded**: 173
