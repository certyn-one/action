# certyn-one/action

Official GitHub Action for Certyn CI verification.

Trigger Certyn test runs, send AI instructions, ask Certyn to inspect release changes, and gate deployments on results.

## Quick start

### Run smoke tests on every PR

```yaml
- uses: certyn-one/action@v1
  with:
    api_key: ${{ secrets.CERTYN_API_KEY }}
    project_slug: my-app
    process_slug: smoke-suite
```

### Post-deploy: bump version, run smoke, and explore changes

```yaml
- uses: certyn-one/action@v1
  with:
    api_key: ${{ secrets.CERTYN_API_KEY }}
    project_slug: my-app
    process_slug: smoke-suite
    environment_key: prod
    instruction: |
      Bump prod version to ${{ github.sha }}.
      Check the checkout page and write test cases for recent changes.
```

When `instruction` is provided alongside `process_slug`, the action:
1. Creates the CI run (smoke tests) as usual
2. Sends the instruction to Certyn AI in the background
3. Polls test results, then waits for the AI conversation to complete
4. Outputs both test results and the AI response

### Ask Certyn without a predefined process

```yaml
- uses: certyn-one/action@v1
  id: certyn
  with:
    api_key: ${{ secrets.CERTYN_API_KEY }}
    project_slug: my-app
    environment_key: staging
    instruction: |
      Review the changes in this deployment.
      Bump the staging environment version to ${{ github.sha }}.
      Run the most relevant smoke coverage, inspect risky areas, and create new test cases for gaps.
```

When `instruction` is provided without `process_slug` or `tags`, the action creates an Ask Certyn run only. Certyn decides how to handle the request based on the project context and instruction.

## Inputs

| Input | Required | Default | Notes |
|---|---|---|---|
| `api_key` | yes | - | Certyn API key |
| `project_slug` | yes | - | Certyn project slug |
| `environment_key` | yes | - | Target environment (e.g., staging, prod) |
| `instruction` | conditional | - | Natural language instruction for Certyn AI. Required when neither `process_slug` nor `tags` is provided |
| `process_slug` | conditional | - | Process to run (recommended for deterministic CI gates) |
| `tags` | conditional | - | Alternative to `process_slug` |
| `api_url` | no | `https://api.certyn.io` | API base URL |
| `repository` | no | `GITHUB_REPOSITORY` | Git metadata |
| `ref` | no | `GITHUB_REF_NAME` | Git metadata |
| `commit_sha` | no | `GITHUB_SHA` | Git metadata |
| `commit_message` | no | push head commit / PR title | Shown as the run title in Certyn |
| `event` | no | `GITHUB_EVENT_NAME` | Git metadata |
| `external_url` | no | current Actions run URL | Link back to CI |
| `idempotency_key` | no | auto-generated | Prevents duplicate runs on retries |
| `wait_for_completion` | no | `true` | Wait for terminal state |
| `timeout_seconds` | no | `1800` | Max wait time |
| `initial_poll_interval_seconds` | no | `10` | Min poll interval |
| `max_poll_interval_seconds` | no | `30` | Max poll interval |
| `fail_on_failed` | no | `true` | Fail when tests fail |
| `fail_on_blocked` | no | `true` | Fail when tests are blocked |
| `fail_on_cancelled` | no | `true` | Fail when run is cancelled |
| `cancel_on_timeout` | no | `true` | Cancel run on timeout |
| `cancel_on_job_cancel` | no | `true` | Cancel run on SIGINT/SIGTERM |
| `cancel_reason` | no | `Cancelled by certyn/action` | Cancel reason |
| `request_timeout_seconds` | no | `30` | Per-request HTTP timeout |
| `http_max_attempts` | no | `4` | Retries for 429/5xx/network errors |
| `results_file` | no | - | Path to a test report to upload. When set, the action **uploads results** instead of triggering a run |
| `results_format` | no | `playwright` | `playwright` (JSON) or `junit` (XML) |
| `suite` | conditional | - | Stable suite id for uploaded results (required with `results_file`) |
| `suite_name` | no | - | Human-readable suite name for uploaded results |

`process_slug` and `tags` are mutually exclusive.

Provide either `instruction`, exactly one of `process_slug` or `tags`, or `instruction` plus exactly one of `process_slug` or `tags`.

## Upload test results

Set `results_file` to push a report your pipeline already produced (Playwright JSON, JUnit XML) into Certyn. The action sends the correct `Content-Type`, retries transient failures, and surfaces pass/fail counts as outputs.

```yaml
- name: Run Playwright
  run: npx playwright test --reporter=json > playwright-report.json || true
- name: Upload results to Certyn
  if: always()
  uses: certyn-one/action@v1
  with:
    api_key: ${{ secrets.CERTYN_API_KEY }}
    project_slug: ${{ vars.CERTYN_PROJECT_SLUG }}
    environment_key: production
    results_file: playwright-report.json
    results_format: playwright
    suite: playwright-e2e
```

## Outputs

| Output | Description |
|---|---|
| `run_id` | Certyn run ID |
| `status_url` | Absolute status URL |
| `app_url` | App URL for run details |
| `test_case_count` | Number of tests in the run |
| `idempotency_replayed` | `true` if reusing an existing run |
| `state` | Final run state (`completed` or `cancelled`) |
| `conclusion` | Final outcome (`success`, `failure`, `action_required`, `neutral`, `cancelled`) |
| `total`, `passed`, `failed`, `blocked`, `pending`, `skipped` | Test counters |
| `verdict_outcome` | Agent-reported CI verdict (`passed` / `failed`; empty if none) |
| `verdict_summary` | One-line agent summary of what was verified and why |
| `conversation_id` | AI conversation ID (when `instruction` is provided) |
| `conversation_state` | Conversation state (`idle`, `failed`, `processing`) |
| `conversation_response` | AI response text |

## Examples

### PR gate with a deterministic smoke suite

Use this when a pull request should fail if core tests fail or are blocked.

```yaml
name: Certyn PR Gate

on:
  pull_request:
    branches: [main]

jobs:
  certyn:
    runs-on: ubuntu-latest
    steps:
      - uses: certyn-one/action@v1
        with:
          api_key: ${{ secrets.CERTYN_API_KEY }}
          project_slug: my-app
          environment_key: staging
          process_slug: smoke-suite
```

### Deployment pipeline with AI instructions

```yaml
name: Deploy & Verify

on:
  push:
    branches: [main]

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      # ... your deploy steps ...

      - name: Verify deployment
        uses: certyn-one/action@v1
        with:
          api_key: ${{ secrets.CERTYN_API_KEY }}
          project_slug: my-app
          environment_key: prod
          process_slug: smoke-suite
          instruction: |
            We deployed version ${{ github.sha }} to production.
            Bump the prod environment version.
            After smoke tests pass, explore the checkout and payment pages.
            Record any observations and propose new test cases.
```

### Ask Certyn after deployment without a predefined suite

Use this when Certyn should decide what to inspect based on project context and your instruction.

```yaml
name: Ask Certyn After Deploy

on:
  push:
    branches: [main]

jobs:
  ask-certyn:
    runs-on: ubuntu-latest
    steps:
      - uses: certyn-one/action@v1
        id: certyn
        with:
          api_key: ${{ secrets.CERTYN_API_KEY }}
          project_slug: my-app
          environment_key: staging
          instruction: |
            We deployed ${{ github.sha }} to staging.
            Bump the staging environment version.
            Inspect the riskiest user journeys affected by this release.
            Run relevant smoke coverage and create new test cases for gaps.

      - name: Print Certyn response
        run: echo "${{ steps.certyn.outputs.conversation_response }}"
```

### Tags instead of process slug

```yaml
- uses: certyn-one/action@v1
  with:
    api_key: ${{ secrets.CERTYN_API_KEY }}
    project_slug: my-app
    tags: smoke,critical
```

### Ask Certyn to choose what to do from release changes

```yaml
- uses: certyn-one/action@v1
  id: certyn
  with:
    api_key: ${{ secrets.CERTYN_API_KEY }}
    project_slug: my-app
    environment_key: staging
    instruction: |
      We deployed ${{ github.sha }} to staging.
      Review the release changes, update the environment version, run relevant smoke checks,
      and create new test cases for any uncovered high-risk behavior.
```

### Pass release change context explicitly

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 2

- name: Build change summary
  id: changes
  run: |
    {
      echo "summary<<EOF"
      git log --oneline -20
      echo ""
      git diff --name-status HEAD~1..HEAD
      echo "EOF"
    } >> "$GITHUB_OUTPUT"

- uses: certyn-one/action@v1
  id: certyn
  with:
    api_key: ${{ secrets.CERTYN_API_KEY }}
    project_slug: my-app
    environment_key: staging
    instruction: |
      We deployed ${{ github.sha }} to staging.

      Release changes:
      ${{ steps.changes.outputs.summary }}

      Bump the staging environment version.
      Run relevant smoke coverage.
      Create new test cases for uncovered high-risk behavior.
```

For large releases, pass a compact summary, changed file list, PR title/body, or release notes instead of a full diff.

### Gate on tagged critical tests

Use tags when you do not want to maintain a dedicated process for a small test subset.

```yaml
- uses: certyn-one/action@v1
  with:
    api_key: ${{ secrets.CERTYN_API_KEY }}
    project_slug: my-app
    environment_key: staging
    tags: smoke,critical
    fail_on_failed: true
    fail_on_blocked: true
```

### Post-deploy smoke plus AI release notes

Use `process_slug` with `instruction` when you want deterministic gating and an AI summary in the same step.

```yaml
- uses: certyn-one/action@v1
  id: certyn
  with:
    api_key: ${{ secrets.CERTYN_API_KEY }}
    project_slug: my-app
    environment_key: prod
    process_slug: production-smoke
    instruction: |
      Production was updated to ${{ github.sha }}.
      Summarize smoke test health, user-facing risk, and recommended follow-up.

- name: Add Certyn summary
  if: always()
  run: |
    cat <<'EOF'
    ${{ steps.certyn.outputs.conversation_response }}
    EOF
```

### Fire and forget (no waiting)

```yaml
- uses: certyn-one/action@v1
  id: certyn
  with:
    api_key: ${{ secrets.CERTYN_API_KEY }}
    project_slug: my-app
    process_slug: smoke-suite
    wait_for_completion: false

- run: echo "Run URL ${{ steps.certyn.outputs.status_url }}"
```

### Use AI response in subsequent steps

```yaml
- uses: certyn-one/action@v1
  id: certyn
  with:
    api_key: ${{ secrets.CERTYN_API_KEY }}
    project_slug: my-app
    process_slug: smoke-suite
    instruction: "Summarize test health and top risks for this release."

- name: Post AI summary to PR
  if: github.event_name == 'pull_request'
  uses: actions/github-script@v7
  with:
    script: |
      github.rest.issues.createComment({
        owner: context.repo.owner,
        repo: context.repo.repo,
        issue_number: context.issue.number,
        body: `## Certyn AI Summary\n\n${{ steps.certyn.outputs.conversation_response }}`
      })
```

## Testing

- Unit tests: `npm test`
- Live smoke: `.github/workflows/live-smoke.yml`

## Recommended rollout

1. Start with `wait_for_completion: false` to validate connectivity.
2. Enable waiting with `fail_on_failed: true` for PR gating.
3. Add `instruction` to deployment workflows for AI-driven post-deploy verification.
