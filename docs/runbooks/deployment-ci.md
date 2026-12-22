---
title: Deployment & CI
category: Runbooks
order: 5
description: Incident response runbook — deployment & ci
access: public
---

# Deployment & CI Incidents

This runbook is for engineers who troubleshoot CI or deploy failures. It assumes access to GitHub Actions, Cloudflare Pages, and the GitHub environment secrets used by the deploy workflows. Use it when CI fails, a deploy is skipped, or the frontend or backend does not update after a push.

Source of truth:

- `.github/workflows/ci.yml`
- `turbo.json`
- `.github/workflows/deploy.yml`
- `.github/workflows/deploy-preview.yml`
- `.github/workflows/release.yml`
- `.github/workflows/skills-update.yml`
- `.github/mergify.yml`
- `.github/renovate.json`
- `ops/docker-compose.yml`

Jump to:

- [Fix a failing CI job](#fix-a-failing-ci-job)
- [Turborepo remote cache](#turborepo-remote-cache)
- [Fix Release Please automation](#fix-release-please-automation)
- [Auto-merge and branch updates](#auto-merge-and-branch-updates)
- [Dependency updates (Renovate)](#dependency-updates-renovate)
- [Vendored agent skills updates](#vendored-agent-skills-updates)
- [Check self-hosted runner capacity](#check-self-hosted-runner-capacity)
- [Explain why a deploy was skipped](#explain-why-a-deploy-was-skipped)
- [Restore a failed Convex deploy](#restore-a-failed-convex-deploy)
- [Restore a failed frontend deploy](#restore-a-failed-frontend-deploy)
- [Run a manual deploy](#run-a-manual-deploy)
- [Restore the backup service](#restore-the-backup-service)
- [Roll back with a revert commit](#roll-back-with-a-revert-commit)
- [Run CI workflows locally with act](#run-ci-workflows-locally-with-act)

## Pipeline Map

| Workflow                   | Trigger                                                                                    | Jobs                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `CI`                       | Pushes to `main` or `develop`; pull requests targeting `main` or `develop`                 | `lint`, `test`, `stripe-contracts`, `build`, `storybook`, `e2e-check`, conditional `e2e-shards` and `e2e`                |
| `Prepare Release`          | Manual `workflow_dispatch`                                                                 | Opens or updates a Release Please preparation PR against `develop` with `RELEASE_PLEASE_TOKEN`                           |
| `Deploy to Production`     | `workflow_run` after successful `CI` push runs on `main`, or manual `workflow_dispatch`    | `deploy-context`, `changes`, `deploy-convex`, `deploy-frontend`, `deploy-backup`, `record-deployment`, `publish-release` |
| `Deploy Preview (develop)` | `workflow_run` after successful `CI` push runs on `develop`, or manual `workflow_dispatch` | `deploy-context`, `changes`, `deploy-convex-dev`, `deploy-frontend-preview`, `record-deployment`                         |
| `Skills Update`            | Mondays 14:17 UTC (`schedule`), or manual `workflow_dispatch`                              | `update`                                                                                                                 |

PRs do not deploy. Automatic deploys use `workflow_run` and only pass `deploy-context` after a successful branch-push CI run on `main` or `develop`. Pull request CI completions cannot pass the deploy-context event guard.

The production deploy workflow uses `concurrency.queue: max` so production deploy runs wait behind any active production deploy instead of canceling it. GitHub announced this syntax on May 7, 2026, but `actionlint` v1.7.12 does not recognize it yet. Until `rhysd/actionlint#654` lands in an `actionlint` release, ignore only the `unexpected key "queue" for "concurrency" section` warning for `.github/workflows/deploy.yml`.

GitHub Actions jobs that need environment-scoped secrets use the selected GitHub environment. CI and component deploy jobs set `deployment: false` so they can read those secrets without adding entries to the repository Deployments sidebar. Only the final `record-deployment` job in each deploy workflow creates the GitHub Deployment record. That job runs after the backend, frontend and (production only) backup jobs and exits with the deploy result, so the Deployment record is successful only when the deploy workflow succeeds.

When troubleshooting automatic deploys, start from the parent `CI` run on the branch push, confirm it completed successfully, then open the separate `Deploy Preview (develop)` or `Deploy to Production` workflow run for deploy logs.

### Two-step CI and the remote cache

CI on `develop` is split so the same work does not run three times (on the PR, in the merge queue, and after the merge):

| Run                                                       | Frontend unit tests                  | E2E                                                                                                                                                                                   | Everything else |
| --------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| Ordinary PR to `develop`                                  | Affected specs (see [`test`](#test)) | `@smoke` tests on Chromium and Mobile Chrome, plus changed specs, or replays a cached full-suite pass when E2E inputs are unchanged (see [`e2e-check` and `e2e`](#e2e-check-and-e2e)) | Runs            |
| Merge-queue PR (`mergify/merge-queue/*`)                  | Full suite with coverage             | Full suite, unless the gate ignores every changed file                                                                                                                                | Runs            |
| Push to `develop` after a queue run                       | Replays the queue run's pass         | Replays the queue run's pass                                                                                                                                                          | Replays         |
| Any other push to `develop`, push to `main`, PR to `main` | Full suite with coverage             | Full suite                                                                                                                                                                            | Runs            |

The rule that picks the reduced PR tier lives in [`scripts/lib/ci-tier.ts`](../../scripts/lib/ci-tier.ts) and is shared by both test selectors.

CI runs lint, tests, builds and each E2E shard as Turborepo tasks. A merge-queue run writes each passing task to the [remote cache](#turborepo-remote-cache). The squash commit that lands on `develop` has the same files, so its push run computes the same task hashes and replays those results instead of running them again. Each runner executing a Turbo task still checks out and installs dependencies, so a fully replayed `develop` run takes a few minutes instead of seconds. It concludes `success`, so `Deploy Preview (develop)` starts as usual.

A task runs in full on the `develop` push when the queue run did not pass it with the same inputs: a direct merge that bypassed the queue, an intermediate commit of a batch, a queue run that skipped E2E, a remote cache outage, or missing `TURBO_*` secrets. Merge through the queue so the full suites run before the merge instead.

Mergify merges a queued PR without a queue run when the PR is first in the queue, up to date with `develop`, and its queue rule is single-step (`merge_conditions` empty or equal to `queue_conditions`) and not `merge-batch`. It then reuses the PR's own checks, which are the reduced tier, and its queue summary says "Checks skipped · PR is already up-to-date". `max_checks_retries` does not prevent this. To stop it, the `develop` queue rule in [`.github/mergify.yml`](../../.github/mergify.yml) is two-step: its `merge_conditions` require `Merge Queue Gate`, a `ci.yml` job that runs only on `mergify/merge-queue/*` branches and fails if any other job failed or was cancelled. Every PR in that lane therefore gets a draft PR and the full suites. If Mergify ever skipped the draft PR, the check would be missing and the PR would wait in the queue instead of merging. The `deps` rule uses `merge-batch`, which always gets a draft PR.

A replayed `test` job restores the coverage files from the cache, so every `develop` push still uploads coverage to Codecov.

### Runner routing

**All `CI` jobs run on GitHub-hosted `ubuntu-latest` runners** (free with unlimited minutes for public repositories; 4 vCPU / 16 GB), including `e2e`. Only the deploy/release workflows still run on the self-hosted Whiterose pool.

`e2e` moved to hosted runners (2026-07-08) because the shared 16-core Whiterose host could fit only ~2 concurrent E2E jobs before saturating: each job draws ~9 cores (Convex local backend ~3, browsers ~5 with WebKit heaviest, node ~1), so a batch of PRs oversubscribed the host and the app-under-test returned `503`s, plus the pool's shared `PLAYWRIGHT_BROWSERS_PATH` volume caused a browser-GC race across Playwright versions. Hosted runners give each E2E job an isolated 4 vCPU / 16 GB with up to 20 in parallel — slower per run than the idle self-hosted box, but no cross-job contention and no shared-volume race. Each shard uses `PW_WORKERS=2` to leave CPU for the local Convex backend. Four browser workers per runner caused backend timeouts, `503`s and session retries.

Hosted runners are ephemeral, so jobs restore caches explicitly. The shared composite action [`.github/actions/setup-node-pnpm`](../../.github/actions/setup-node-pnpm/action.yml) installs pnpm plus the `.nvmrc` Node version, resolves the pnpm store path and pnpm major version dynamically, and restores the store via `actions/cache/restore` without saving it, using the key `pnpm-store-<os>-v<major>-<lockfile-hash>`. Only the `build` job persists the pnpm store with `actions/cache/save` after `pnpm install --frozen-lockfile`, gated on `push` events to `develop` or `main` when the primary key misses. Keeping PR runs restore-only stops PR-scoped pnpm stores from crossing GitHub's 10 GB cache cap and evicting the `develop` baseline or Playwright browser cache, and saving from one job removes the multi-job cache save race on pushes. The `build` job and each Playwright runner also restore the Angular build cache at `frontend/.angular/cache` via `actions/cache`, and each Playwright runner caches browsers at `~/.cache/ms-playwright` keyed on the resolved Playwright version. On a replay, that runner skips browser installation and both cache restores. Because the Angular CLI disables its build cache under CI, `build` and the Playwright runners enable it at runtime with `ng config cli.cache.environment all`, keeping that setting scoped to hosted CI jobs so self-hosted deploy builds on Whiterose do not switch to persistent incremental caching.

The `e2e-check` gate intentionally has no `needs:` on `lint`/`test`/`build`: E2E starts in parallel with the fan-out, so wall-clock is `max(fan-out, e2e)` instead of their sum. A run that fails lint can waste both shards of a full run, bounded on PRs by the `cancel-in-progress` concurrency group on re-push (`cancel-in-progress` applies to `pull_request` events only, not branch pushes). `stripe-contracts` keeps `needs: [lint]` to conserve Stripe sandbox API quota.

Branch protection on both `develop` and `main` requires these checks before merge:

- `Lint + Typecheck (ESLint + tsc)`
- `Unit Tests`
- `Stripe Sandbox Contracts`
- `Build Frontend`
- `E2E Gate`
- `E2E Tests`
- `Mergify Merge Protections`

**Storybook required status check:** the `storybook` CI job (`Build Storybook`) is enabled in `.github/workflows/ci.yml` on `@storybook/angular-vite` (Storybook 11). `Build Storybook` was removed from the `develop` and `main` required status checks on 2026-07-08 while the job was disabled for Angular 22. Once this change is on `develop` and `main`, re-add `Build Storybook` to branch protection on both branches:

```bash
for branch in develop main; do
  gh api -X POST "repos/DahliaWitt/braket-tickets/branches/$branch/protection/required_status_checks/contexts" \
    -f 'contexts[]=Build Storybook'
done
```

Verify the live policy with:

```bash
for branch in develop main; do
  gh api "repos/DahliaWitt/braket-tickets/branches/$branch/protection" \
    --jq '{branch: "'$branch'", required_status_checks: .required_status_checks.contexts, required_pull_request_reviews: .required_pull_request_reviews.required_approving_review_count}'
done
```

`required_pull_request_reviews` prints `null` for `develop`. Its pull request requirement lives in a repository ruleset instead (see [Pull request requirement on `develop`](#pull-request-requirement-on-develop)).

### Pull request requirement on `develop`

`develop` requires pull requests through the repository ruleset `develop: require pull requests (Mergify exempt)` (ID `29703665`), not through classic branch protection. Classic protection on `develop` still holds the required status checks and blocks force pushes and deletions. `main` keeps its pull request requirement in classic protection.

The ruleset has two bypass actors:

- The Mergify GitHub App (`Integration`, `actor_id: 10562`) with `bypass_mode: exempt`.
- The repository admin role (`RepositoryRole`, `actor_id: 5`) with `bypass_mode: always`, which matches the previous `enforce_admins: false` behaviour.

**Why a ruleset:** the `deps` lane's `merge_method: merge-batch` can push batch merge commits to `develop` directly instead of merging a pull request, so Mergify must be allowed to bypass the pull request requirement. Without the bypass, the Mergify dashboard reports "Required pull requests block the queue". Classic branch protection cannot grant it on this user-owned repository: setting `bypass_pull_request_allowances` returns HTTP 500.

Do not re-add `required_pull_request_reviews` to `develop`'s classic protection. Classic rules and rulesets both apply, and the classic rule has no Mergify bypass, so it would block the `deps` lane again.

Verify the ruleset with:

```bash
gh api repos/DahliaWitt/braket-tickets/rulesets/29703665 \
  --jq '{name, enforcement, bypass_actors, rules: [.rules[].type]}'
gh api repos/DahliaWitt/braket-tickets/rules/branches/develop --jq '.[].type'
```

## Auto-merge and branch updates

Merges into `develop` run through the Mergify GitHub App configured in [`.github/mergify.yml`](../../.github/mergify.yml). `main` keeps `required_status_checks.strict: true` and stays outside the merge queue so `develop` -> `main` promotions remain manual merge commits.

How PRs enter the `develop` merge queue:

1. Open the PR against `develop`. Human and agent PRs stay idle until a maintainer signs off.
2. Sign off by ticking the checkbox in Mergify's PR comment or commenting `@mergifyio queue`. Renovate's five safe minor/patch groups enter the queue automatically via `auto_merge_conditions` matching their `renovate/*` branch names.
3. Mergify injects `develop`'s GitHub required status checks (`branch_protection_injection_mode: queue`) and tests queued PRs against the latest `develop` with up to two parallel speculative checks (`max_parallel_checks: 2`). Two full drafts can occupy four of the 20 hosted runner slots for E2E alone. Mergify routes the PR to the first matching queue rule in `.github/mergify.yml` (`deps` first, then `develop`), bisecting failed batches automatically.

Two ordered `queue_rules` lanes handle `develop`:

- **`deps` lane (matched first):** Matches `author = renovate[bot]` or PR titles matching `^chore\(deps(-dev)?\):`. Uses `merge_method: merge-batch`, `branch_protection_injection_mode: queue`, `commit_message_format` (`title: pr-title`, `body: empty`), `batch_size` `min: 1` / `max: 5`, and `batch_max_wait_time: 2 min`. Because `-conflict` is omitted from `auto_merge_conditions`, `merge_protections`, and `deps.queue_conditions`, conflicting Renovate and dependency PRs can still enter the queue so `conflict_resolvers: [{auto: true}]` resolves `package.json` and `pnpm-lock.yaml` conflicts directly inside the batch branch. Keeping `branch_protection_injection_mode: queue` keeps E2E and all required checks running on individual PRs before queueing. Because `release-please-config.json` hides `chore` commits, `merge-batch` merge commits do not pollute Release Please changelogs.
- **`develop` lane (fallback):** Matches all non-dependency PRs. Keeps `merge_method: squash`, `-conflict`, `pr-title` with an empty commit body, `batch_size` `min: 1` / `max: 5`, and `batch_max_wait_time: 1 min`, so Release Please changelogs stay clean and solo PRs merge without waiting 2 minutes.

Security and approval rules enforced by `.github/mergify.yml`:

- External and fork pull requests (any PR with `from-fork` or authored by someone other than `DahliaWitt` or `renovate[bot]`) require at least one approving review from a maintainer (`#approved-reviews-by >= 1`) before they can enter the queue or merge.
- `queue`, `requeue`, and `dequeue` commands (and Mergify's PR checkbox) require `sender-permission >= write`.
- PRs that are draft, carry the `in-progress` label, or have requested changes (`#changes-requested-reviews-by > 0`) are blocked globally by `merge_protections` and both queue lanes. Merge conflicts (`-conflict`) block the `develop` squash lane only, not the `deps` lane.
- `conflict_resolvers` (`auto: true`, preview) resolves structural conflicts with `develop` (including `pnpm-lock.yaml`, `package.json`, TypeScript, JSON, Markdown, and workflow files) directly inside the `deps` `merge-batch` branch without pushing back to Renovate or PR branches. Real overlapping edits still fail batching, dequeue the PR, and require manual resolution.

**Why `strict: false` stays on `develop`:** GitHub's "Require branches to be up to date before merging" (`strict: true`) blocks Mergify's batched and speculative draft-PR merges because GitHub checks the PR branch rather than the temporary `mergify/merge-queue/*` branch. Leaving `strict: false` on `develop` lets Mergify test every queued batch against the latest `develop` before merging. Avoid bypassing the queue with direct `gh pr merge` while batches are in flight, because `reset_on_external_merge: always` restarts active queue checks on external merges.

**Dashboard requirement:** `merge_protections` and `auto_merge_conditions` (Renovate auto-queueing) require **Merge Protections** to be enabled for `DahliaWitt/braket-tickets` in `https://dashboard.mergify.com`, with `Mergify Merge Protections` (`app_id: 10562`) listed in GitHub's required status checks. `post_comment: false` keeps protection details in the GitHub check run without posting comment noise on PRs.

Verify the live settings with:

```bash
gh api repos/DahliaWitt/braket-tickets --jq '{allow_auto_merge,allow_squash_merge,allow_merge_commit}'
gh api repos/DahliaWitt/braket-tickets/branches/develop/protection/required_status_checks --jq '{strict, contexts}'
```

## Dependency updates (Renovate)

Dependency updates run via the Mend Renovate GitHub App configured in [`.github/renovate.json`](../../.github/renovate.json). Dependabot version updates and Dependabot security update PRs are disabled so the two bots do not open duplicate PRs; GitHub Dependabot Alerts remain enabled in Repository Settings so Renovate can read security advisories through `vulnerabilityAlerts`.

- **Schedule:** npm updates run weekly before 9am Monday (`America/Los_Angeles`). GitHub Actions and Dockerfiles (`ops/Dockerfile`, `infra/runner/Dockerfile`) run monthly on the 1st before 10am. `.github/act/Dockerfile`, `infra/runner/compose.yml` (local `braket-runner:latest` image), and `pnpm-workspace.yaml` `overrides` (temporary CVE floor pins) are disabled in `.github/renovate.json`.
- **Cooldowns:** `minimumReleaseAge` is 3 days for patch, 7 days for minor, and 21 days for major, with `internalChecksFilter: "strict"` so Renovate waits out the cooldown before opening a PR. Security advisories bypass cooldown and schedule via `vulnerabilityAlerts`.
- **Auto-merge policy:** Renovate sets `automerge: false` so it never merges outside Mergify. Mergify's `auto_merge_conditions` matches `author = renovate[bot]` and the five safe group branches (`renovate/production-minor-patch`, `renovate/development-minor-patch`, `renovate/angular`, `renovate/observability`, `renovate/actions-minor-patch`) to queue them into the `deps` `merge-batch` lane (even when conflicting on `package.json` or `pnpm-lock.yaml`) once all required CI checks pass. `convex`, `auth`, `stripe`, `storybook`, Dockerfiles, `iyaki/skills-update` (its own `skills-update-action` group, because the [Skills Update workflow](#vendored-agent-skills-updates) runs it with a write token), and all major updates wait for maintainer sign-off via Mergify's PR checkbox.
- **Major updates:** All major bumps require approval via the **Dependency Dashboard** GitHub issue (`dependencyDashboardApproval: true`) so Angular majors can be run with `ng update` and risky bumps do not open unprompted PRs. Major bumps for `@types/node`, `.nvmrc`, and Docker `node` are disabled and stepped manually to the next even Active LTS line.
- **Manual trigger or debugging:** Check the **Dependency Dashboard** issue checkbox ("Check this box to trigger a request for Renovate to run again on this repository"), or inspect recent runs in the Mend Developer Portal (`https://developer.mend.io`). Validate config edits locally before merging:

```bash
pnpm --package=renovate dlx renovate-config-validator --strict
```

## Vendored agent skills updates

Renovate has no manager for `skills-lock.json`, so the `Skills Update` workflow ([`.github/workflows/skills-update.yml`](../../.github/workflows/skills-update.yml)) keeps the vendored skills in `.agents/skills/` current. `.claude/skills` is a symlink to `.agents/skills`.

- **Schedule:** Mondays at 14:17 UTC (06:17 PST, 07:17 PDT), inside Renovate's `before 9am on monday` window. Run it by hand from the Actions tab or with `gh workflow run skills-update.yml --ref develop`.
- **What it runs:** the third-party action `iyaki/skills-update`, pinned by commit SHA to v1.0.1. The workflow replaces the action's default `npx` command with `pnpm dlx skills@<SKILLS_CLI_VERSION> update -p -y`. That command updates every `skills-lock.json` entry that records a `skillPath` (see [Skills the workflow cannot update](#skills-the-workflow-cannot-update)), so the workflow keeps no list of skills. The CLI version is pinned in the workflow's `SKILLS_CLI_VERSION` env value, and Renovate does not track it.
- **Agent targeting:** when the CLI detects no coding agent, it installs for every agent it knows, including into `skills/` and `agent/`. A GitHub runner has none, so the workflow creates `~/.claude` first. The CLI then targets Claude Code and the universal `.agents/skills` directory, and `.claude/skills` links to `.agents/skills`.
- **Path allowlist:** the action commits only `skills-lock.json` and `.agents/skills/**`. If the update touches any other path, the run fails and opens no PR.
- **Security audit:** the CLI checks each update against the skills.sh audits and prints flagged skills with review links. It still installs a flagged update under `-y`. The action sets `DISABLE_TELEMETRY` and `DO_NOT_TRACK`, which also turn the audit off, so the workflow unsets both for the CLI. That also turns on the CLI's anonymous usage telemetry to skills.sh.
- **Output:** each run writes the CLI output to the job summary. When files change, the run pushes the rolling branch `chore/skills-update` and opens or updates one PR against `develop` titled `chore(skills): update vendored agent skills`, with the `dependencies` label. The PR body holds the review steps and links the latest run. Each run also posts its CLI output as a PR comment.
- **Rolling branch:** the action pushes without `--force`. While an update PR is open, the workflow adds new commits on top of its branch, and the CLI reads `skills-lock.json` from that branch. Lock changes that land on `develop` in the meantime, such as a newly migrated entry, reach the workflow only after the update PR is merged or closed. If the update PR conflicts with `develop`, close it: the next run rebuilds the branch from `develop`. When no update PR is open, it deletes any leftover `chore/skills-update` branch first, because the repo does not delete head branches on merge.

### Review an update PR

Skill text is prompt content that agents execute, so every update PR needs a human review. Never auto-merge it.

1. Read the full diff, especially changed `SKILL.md` files and new commands, URLs, or tool permissions.
2. Read the audit warnings in every "skills CLI output" comment on the PR and follow the review link for each flagged skill. A run only audits the skills it updates, so an earlier warning appears only in that run's comment.
3. Close and reopen the PR to start CI. GitHub does not trigger workflows for PRs opened or pushed with `GITHUB_TOKEN`, so the required checks never start on their own. Do this again after each later bot push.
4. Approve and queue it. The author is `github-actions[bot]`, so Mergify's external-PR protection requires one approving review, and the branch is not in Renovate's `auto_merge_conditions`.

To reject an update, close the PR. The next run deletes the branch and opens a fresh PR from `develop`, so the rejected change comes back every week until the skill is removed from `skills-lock.json`.

The first CLI write migrates `skills-lock.json` from version 1 to version 2 and rewrites the whole file. It sorts each entry's keys and recomputes every `computedHash`. It blanks the hash of any skill whose installed files no longer match the version 1 hash.

### Skills the workflow cannot update

`skills update` only updates lock entries that record a `skillPath`. It lists every other entry under "cannot be updated automatically (installed before skillPath tracking)" in the job summary. List those entries with:

```bash
jq -r '.skills | to_entries[] | select(.value.skillPath == null) | .key' skills-lock.json
```

To make an entry updatable, reinstall it in a reviewed PR with the pinned CLI, for example `pnpm dlx skills@1.10.1 add angular/skills --skill angular-developer --agent claude-code -y`. Keep `--agent claude-code`: without it, outside an agent session, the CLI can also write `skills/` and `agent/`. This installs the latest upstream version and records `skillPath` and `commit`. Check `pnpm dlx skills@1.10.1 add <source> --list` first: an upstream repo may have renamed, merged, or moved its skills.

## Check self-hosted runner capacity

The repository uses five self-hosted GitHub Actions runners on the Whiterose host. They serve **only the deploy/release workflows** — all `CI` jobs, including `e2e`, run on GitHub-hosted runners (see [Runner routing](#runner-routing)). The fleet was left at five for deploy concurrency; since CI no longer uses it, scaling down (`docker compose` in the `github-runner` project) is safe if the host is needed for other workloads.

- `whiterose_1`
- `whiterose_2`
- `whiterose_3`
- `whiterose_4`
- `whiterose_5`

On Whiterose, the runner fleet is managed by the host-local Unraid compose project at `/boot/config/plugins/compose.manager/projects/github-runner/docker-compose.yml`. The containers are named `github-runner-1` through `github-runner-5`, use the `braket-runner:latest` image, and share the Docker socket plus a cached `pnpm` volume. (These runners now handle only deploys; the previously shared `/opt/playwright-browsers` volume and its browser-GC workaround are gone with `e2e` — see [Runner routing](#runner-routing). Deploys build the frontend but do not run Playwright.)

**Node.js version (Angular 22):** Angular 22 requires a newer Node.js patch than the `braket-runner:latest` image historically baked in (its NodeSource install lagged Angular's floor). The pinned version lives in one place — [`.nvmrc`](../../.nvmrc) — and CI and deploy workflows install it via `actions/setup-node` (`node-version-file: .nvmrc`), prepending it to `PATH` so jobs are correct regardless of the image. To remove the per-job Node install overhead, align the runner image's Node install in [`infra/runner/Dockerfile`](../../infra/runner/Dockerfile) with `.nvmrc`, then rebuild and redeploy:

```bash
# On the Whiterose host, from the repo checkout:
docker build -t braket-runner:latest infra/runner/
# then recreate the fleet from the compose project directory:
docker compose -p github-runner up -d --force-recreate
```

Check GitHub registration state from a local shell with repository access:

```bash
gh api repos/DahliaWitt/braket-tickets/actions/runners --paginate \
  --jq '.runners[] | [.name,.status,.busy,([.labels[].name]|join(","))] | @tsv'
```

Check host state over SSH:

```bash
ssh whiterose 'cd /boot/config/plugins/compose.manager/projects/github-runner && docker compose ps'
ssh whiterose 'docker stats --no-stream github-runner-1 github-runner-2 github-runner-3 github-runner-4 github-runner-5'
ssh whiterose 'uptime && free -h && df -h /var/lib/docker /mnt/user /'
```

If a new runner container starts but GitHub rejects it with `The runner registration has been deleted from the server, please re-configure`, remove only the affected new runner container, clear that runner's persistent volume, and recreate it from the compose project. Do not clear volumes for active runners that may be running jobs.

## Fix Release Please automation

The `Prepare Release` workflow is manual. Run it before promoting `develop` to `main` when the changelog, manifest, and version should be refreshed. It sets `target-branch: develop` so Release Please prepares the release on the integration branch instead of creating a second post-promotion commit on `main`.

After the Release Please PR has merged into `develop`, promote `develop` to `main` with a merge commit. The production deploy workflow publishes the GitHub Release only after the production deployment succeeds. A GitHub Release should therefore mean that the release manifest version reached production.

`RELEASE_PLEASE_TOKEN` needs repository-scoped `Contents: Read and write`, `Pull requests: Read and write`, and `Issues: Read and write` permissions so the manual preparation workflow can open or update Release Please PRs. Release publishing uses the production deploy workflow's `GITHUB_TOKEN` after deployment succeeds.

The repository Actions workflow permission must allow GitHub Actions to create and approve pull requests. Verify it with:

```bash
gh api repos/DahliaWitt/braket-tickets/actions/permissions/workflow --jq '.'
```

Expected values:

```json
{
  "default_workflow_permissions": "write",
  "can_approve_pull_request_reviews": true
}
```

The repository auto-merge setting can stay enabled for ordinary pull requests, but the release lane no longer depends on an automatic Release Please PR merge to `main`:

```bash
gh api repos/DahliaWitt/braket-tickets --jq '{allow_auto_merge,default_branch}'
```

Release Please reads conventional commits from `develop` history when it builds the release preparation PR body and `CHANGELOG.md`. This repository uses a Git Flow-style branch model, so promotion PRs from `develop` to `main` must preserve branch ancestry with merge commits. Feature PRs into `develop` should use squash merge with a curated conventional PR title. Promotion PRs into `main` should use a merge commit, not squash or rebase, and their titles should be non-releasable, for example `chore(release): promote develop to main`.

The repository merge settings are part of the Release Please contract:

- Merge commits are enabled so `develop` can be promoted to `main` without rewriting commit SHAs.
- Rebase merges are disabled because they rewrite `develop` commits on `main` and make later `develop` -> `main` PRs look much larger than they are.
- Squash merges stay enabled for feature PRs into `develop`.
- Merge and squash commit bodies are blank so Release Please does not parse duplicate conventional commit messages from PR bodies or branch commit lists.

Verify the merge policy with:

```bash
gh api repos/DahliaWitt/braket-tickets \
  --jq '{allow_merge_commit,allow_squash_merge,allow_rebase_merge,merge_commit_title,merge_commit_message,squash_merge_commit_title,squash_merge_commit_message}'
```

Expected values:

```json
{
  "allow_merge_commit": true,
  "allow_squash_merge": true,
  "allow_rebase_merge": false,
  "merge_commit_title": "PR_TITLE",
  "merge_commit_message": "BLANK",
  "squash_merge_commit_title": "PR_TITLE",
  "squash_merge_commit_message": "BLANK"
}
```

## Fix a failing CI job

### `lint`

The `lint` job runs these checks as Turborepo tasks:

- `./scripts/validate.sh run '//#check:convex-generated'`
- `./scripts/validate.sh lint`
- `./scripts/validate.sh typecheck`
- `./scripts/validate.sh run backend#check:logging`

`./scripts/validate.sh lint` runs these package scripts in parallel and fails
on the first one that fails. `pnpm lint` runs the same set without the cache:

| Script                   | Scope                                                                                                 |
| ------------------------ | ----------------------------------------------------------------------------------------------------- |
| `lint:frontend`          | `frontend/src`, type-aware (`frontend/tsconfig.json`)                                                 |
| `lint:convex`            | `backend/convex`, type-aware for non-test files (`backend/convex/tsconfig.json`)                      |
| `lint:other`             | Everything else under the repo root, AST-only                                                         |
| `lint:ifttt`             | `ifttt-lint --scan .` plus `pnpm check:ifttt-diff` (see below)                                        |
| `check:authz-boundaries` | `backend/scripts/check-authz-boundaries.ts`                                                           |
| `check:event-time-drift` | `scripts/check-event-time-drift.ts`                                                                   |
| `build:docs-manifest`    | Builds the help-center manifest; fails on malformed frontmatter in `docs/` or `frontend/public/docs/` |

All three ESLint scopes use the single root `eslint.config.mjs`. Each ESLint
process builds at most one TypeScript program, so the parallel run does not
duplicate type-checking work. To see one scope's full output after a failure,
run that script alone, for example `pnpm lint:frontend`. `pnpm lint:root` lints
the whole repo in one process, and `pnpm fix` applies autofixes across it.

Do not add ESLint `--concurrency` or `--cache` to these scripts. Each
`--concurrency` worker builds its own TypeScript program, which made lint slower
and used 2.7x to 3.3x the memory. `--cache` returned `exit=0` on cross-file
type-aware errors such as `@typescript-eslint/no-floating-promises` and
`@convex-dev/import-wrong-runtime`, so it is unsafe in CI.

GitHub Actions runs that freshness gate with the job's selected GitHub environment
(`development` for `develop` and preview PRs, `production` for `main` and production PRs)
and expects `CONVEX_DEPLOYMENT` to be present as an environment-scoped GitHub variable.
That variable is Doppler-synced and must exist before `pnpm check:convex-generated`
can resolve the existing Convex deployment.

Local repro:

```bash
pnpm check:convex-generated
pnpm lint
pnpm typecheck
pnpm check:convex-logging
```

If the failure is the file-coupling gate, reproduce it with the same command CI runs:

```bash
BASE_SHA=<base_sha_from_pr_or_push> pnpm check:ifttt-diff
```

[`scripts/check-ifttt-diff.ts`](../../scripts/check-ifttt-diff.ts) diffs from `merge-base(HEAD, BASE_SHA)`
to `HEAD` and runs `ifttt-lint` on it. If the merge-base is missing (force push, all-zero `before` SHA),
it warns and checks `HEAD~1..HEAD` only. Without `BASE_SHA` it checks uncommitted changes.
If `git diff` fails, the check fails: it no longer passes on an empty diff.
The `lint` job checks out with `fetch-depth: 0` so the merge-base exists.

### `test`

The `test` job runs the root Vitest suite (`//#test:root`: every `scripts/` and `shared/` test, including the CI test selectors' own tests, the generated-asset mirror tests in `scripts/lib/mirror-directory.test.ts`, and the coupling-check tests in `scripts/check-ifttt-diff.test.ts`), the ESLint rule tests, frontend unit tests, Convex unit tests (`backend#test:coverage`), and coverage assertions. The mirror tests guard [`scripts/lib/mirror-directory.ts`](../../scripts/lib/mirror-directory.ts), which updates `frontend/.generated-public` and `frontend/public/docs/developers` in place so frontend typecheck, build, and test can run at the same time. `pnpm typecheck:frontend` builds into `frontend/dist/typecheck`, so it never overwrites the `frontend/dist/frontend` output that `pnpm --filter frontend build` produces and Wrangler deploys.

Frontend unit tests run through [`scripts/run-affected-frontend-tests.ts`](../../scripts/run-affected-frontend-tests.ts) in one of three modes:

- **`related`:** On ordinary pull requests targeting `develop` with scoped `frontend/src/`, `frontend/functions/`, or non-spec `frontend/e2e/` `.ts` changes, the script runs `pnpm run pretest`, maps any changed `.html`, `.css`, or `.scss` file to its owning component `.ts` file (via `templateUrl`, `styleUrl`, and `styleUrls`, plus `legal-version-sync.spec.ts` for legal templates), and runs `vitest related <files...> --run --passWithNoTests` without `--coverage`. Frontend coverage assertion and Codecov upload are skipped; Convex coverage still uploads.
- **`skip`:** On ordinary pull requests targeting `develop` with no frontend unit-test-relevant changes (such as docs, backend files outside `backend/convex/_generated/`, `frontend/e2e/**/*.e2e-spec.ts`, `frontend/public/`, Storybook config/MDX stories, or frontend tool configs), the script exits cleanly without booting Vitest.
- **`full`:** On Mergify merge-queue PRs (`mergify/merge-queue/*`), pull requests targeting `main` (or any non-`develop` base), branch pushes to `develop` or `main`, missing `BASE_SHA`, git diff errors, unrecognized `frontend/src/` files, unresolvable `.html`/`.css`/`.scss` assets, or global trigger edits (`.nvmrc`, `.github/actions/setup-node-pnpm/**`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `frontend/package.json`, `frontend/vitest.config.ts`, `frontend/src/test-setup.ts`, `frontend/src/testing/mock-auth-client.ts`, `frontend/src/declarations.d.ts`, `frontend/angular.json`, `frontend/.postcssrc.json`, `frontend/tsconfig*.json`, `frontend/scripts/**`, `shared/**`, `backend/convex/_generated/**`, `.github/workflows/ci.yml`, `scripts/run-affected-frontend-tests.ts`, `scripts/lib/ci-tier.ts`, `scripts/with-env.ts`), the script runs the full suite with coverage as the cached `frontend#test:coverage` task (`./scripts/validate.sh run frontend#test:coverage`), enforces `frontend/coverage/coverage-final.json`, and uploads the `frontend` flag to Codecov. A cache hit restores that file.

Before merge, only the Mergify merge queue (and PRs targeting `main`) runs the full frontend `--coverage` suite; merging directly through GitHub skips that pre-merge backstop and relies on the post-merge `develop` push run.

Codecov reporting is set in [`codecov.yml`](../../codecov.yml). The `codecov/project/convex` and `codecov/project/frontend` statuses fail only when a flag's coverage drops more than 1% below the base commit. The patch status (80%) is informational and never fails. Codecov posts its PR comment only when project coverage drops, so a PR that leaves a few changed lines uncovered gets no comment. The absolute coverage floors are the Vitest `thresholds` in [`backend/vitest.config.ts`](../../backend/vitest.config.ts) and [`frontend/vitest.config.ts`](../../frontend/vitest.config.ts), which fail the `test` job whenever that suite runs with `--coverage` (frontend only in `full` mode).

Local repro:

```bash
pnpm test:frontend
pnpm test:convex
```

To inspect which mode the frontend selector picks against a base ref without running Vitest:

```bash
GITHUB_EVENT_NAME=pull_request GITHUB_BASE_REF=develop GITHUB_HEAD_REF=your-branch \
  pnpm exec tsx scripts/run-affected-frontend-tests.ts --dry-run --base origin/develop
```

If coverage artifacts are missing in CI, start by fixing the underlying test failure. The workflow fails hard when `backend/coverage/coverage-final.json` is not emitted, and fails hard in `full` mode when `frontend/coverage/coverage-final.json` is not emitted.

### `stripe-contracts`

The Stripe contract lane is pinned to the GitHub `development` environment and runs the contract tests as a Turborepo task:

```bash
./scripts/validate.sh run backend#test:stripe-contracts
```

The Stripe keys reach the task without changing its hash, so a pass replays until the backend sources change. To test the sandbox itself, run `TURBO_FORCE=true ./scripts/validate.sh run backend#test:stripe-contracts` locally, or the uncached `pnpm test:convex:sandbox`. The task needs only `STRIPE_SECRET_KEY` and `STRIPE_SANDBOX_CONNECTED_ACCOUNT_ID`.

If this job fails, treat it as a sandbox credential, fixture, or contract-drift problem, not a production payment incident.

### `build`

The frontend build job runs the `frontend#build:ci` Turborepo task:

```bash
./scripts/validate.sh run frontend#build:ci
```

The task runs `pnpm build --stats-json`, then `size-limit --json > reports/bundle-size.json`, in `frontend/`. The `bundle-analysis` artifact holds `frontend/dist/frontend/browser-stats.json` and `frontend/reports/bundle-size.json`; a cache hit restores both.

The size-limit report has two entries. Angular CLI budgets in `frontend/angular.json` still enforce the complete initial chunk set.

For CSS size regressions, check the Tailwind sources in [the app stylesheet](../../frontend/src/app-styles.css). The app excludes unit specs and Storybook examples. Storybook loads [the shared stylesheet](../../frontend/src/styles.css) directly.

- `Braket Tickets Root Entrypoints`: `main*.js` plus `styles*.css`, brotlied. Use this to catch regressions in the root entrypoint assets.
- `Braket Tickets Total JS/CSS`: all emitted JavaScript and CSS, brotlied. This includes lazy route chunks for admin, docs, scanner, payment, and export flows.

CI uses `https://placeholder.convex.cloud` for build validation. Local `pnpm validate` uses the same fallback when both `CONVEX_URL` and `PROD_CONVEX_URL` are empty. Deploy builds require a configured URL. If the deploy build later fails, switch to [Restore a failed frontend deploy](#restore-a-failed-frontend-deploy) and check the deploy workflow secrets there.

### `e2e-check` and `e2e`

`e2e-check` decides whether `e2e` runs and which specs it runs:

```bash
npx tsx scripts/run-affected-e2e.ts --check-only
```

The script picks one of two tiers from the GitHub event:

- **`pr`** (ordinary pull requests targeting `develop`): a reduced run on the `chromium` and `Mobile Chrome` projects. `Mobile Chrome` only ever runs `@smoke` tests; WebKit and Mobile Safari wait for the queue.
  - An app change (`frontend/src/`, `backend/convex/`, dependencies, or anything else the `full` tier would run the suite for) runs the tests tagged `@smoke`.
  - Changed `frontend/e2e/**/*.e2e-spec.ts` files also run in full on `chromium`.
  - A change to any other file under `frontend/e2e/` or to `frontend/playwright.config.ts` runs the whole suite on every project.
  - The job passes the selection to Playwright as one `--grep` pattern, for example `@smoke|payments/purchase-flow\.e2e-spec\.ts`.
- **`full`** (Mergify merge-queue PRs, pull requests targeting `main`, branch pushes, local runs): any change outside the ignore list (docs, `.github/`, editor config) and the test-only list runs the whole suite. This is the run that gates the merge.

An app change that breaks a test outside the smoke set therefore fails in the merge queue, not on the PR: Mergify removes the PR from the queue and reports the failing check on it. Reproduce locally with the commands in [`.claude/rules/e2e.md`](../../.claude/rules/e2e.md). Tag a test `@smoke` to make it run on every PR; the same tag also selects the tests that run on the mobile and WebKit projects.

To see what a tier selects for the current branch without running anything:

```bash
GITHUB_EVENT_NAME=pull_request GITHUB_BASE_REF=develop GITHUB_HEAD_REF=your-branch \
  npx tsx scripts/run-affected-e2e.ts --check-only
```

When `should_run=true`, the selector's `grep` output determines how many runners start Playwright.

- A nonempty pattern runs one filtered suite in `E2E Tests` (`e2e`).
- An empty pattern starts `e2e-shards` with `E2E_SHARD=1/2` and `2/2`. Each runner starts its own Convex backend and runs Playwright setup. Both shards finish even if one fails. The required `E2E Tests` job then needs a runner briefly to check the matrix result. It skips checkout and dependency installation. A failed, cancelled or skipped matrix blocks a full run.

[The shared E2E action](../../.github/actions/run-e2e/action.yml) probes the cache with `E2E_REPLAY_ONLY=1 ./scripts/validate.sh e2e` before installing browsers. Turbo hashes both `E2E_GREP` and `E2E_SHARD`, so each full-suite shard replays independently. Because ordinary PRs are read-only (`remote:r`) and CI writers only ever populate full-suite shards (`E2E_GREP=""`, `E2E_SHARD=1/2` and `2/2`), filtered PR runs (`E2E_GREP` non-empty) probe every full-suite shard instead; when all shards replay with valid signatures, the filtered run skips Playwright. If replay fails, that runner installs browsers and runs `./scripts/validate.sh e2e 1680`. Each shard that runs Playwright uploads its own report (`playwright-report-1` or `playwright-report-2`). Failure logs use the same suffix on `e2e-logs`. Filtered runs keep the unsuffixed artifact names.

To reproduce a shard locally, use `ALL_BROWSERS=1 PW_WORKERS=2 E2E_SHARD=1/2 ./scripts/validate.sh e2e`. Substitute `2/2` for the second shard. Leave `E2E_SHARD` unset for an unsharded run or a smoke run (`ALL_BROWSERS=1 E2E_GREP=@smoke ./scripts/validate.sh e2e`).

If `e2e` is skipped unexpectedly, inspect the `e2e-check` output first: it prints the tier and the reason for each changed file. The deploy path is not blocked by a skipped `e2e` job when the gate decides nothing relevant changed.

## Turborepo remote cache

CI uses the Cloudflare Worker `braket-turbo-cache`, built from
[turborepo-remote-cache 5.4.0](https://github.com/AdiRishi/turborepo-remote-cache/tree/2305ba693ae8c47482ab22c280789ca20dcd3713).
Its `R2_STORE` binding points to the private R2 bucket `braket-turbo-cache`.
See [Validation](../validation.md#remote-cache-in-ci) for task inputs and cache modes.

When upgrading, keep the Worker name, bucket and `TURBO_TOKEN` secret.
Before building, set the Worker name and R2 bucket name in the upstream
`apps/api/wrangler.jsonc` to `braket-turbo-cache`. Set
`BUCKET_OBJECT_EXPIRATION_HOURS` to `168`. Omit the optional D1 stats
database and KV binding. The server prefers KV if both stores are bound.

If a push repeats a passing queue task, compare the task hashes and
`TURBO_CACHE` values in both job logs. CI reruns a task if it cannot
retrieve a valid artifact.

### Secrets

`.github/workflows/ci.yml` reads four repository secrets:

| Secret                             | Value                                                        |
| ---------------------------------- | ------------------------------------------------------------ |
| `TURBO_API`                        | The Worker's URL, for example `https://<worker>.workers.dev` |
| `TURBO_TOKEN`                      | The bearer token stored as the Worker's `TURBO_TOKEN` secret |
| `TURBO_TEAM`                       | Any fixed name; it namespaces the artifacts on the server    |
| `TURBO_REMOTE_CACHE_SIGNATURE_KEY` | The HMAC key Turborepo signs and verifies each artifact with |

If any of the four is unset, CI runs every task without a remote cache and
still passes. Fork PRs never see repository secrets, and the workflow withholds
the token and signing key from Renovate PRs.

### Trust model

- **One token reads and writes.** The server has no read-only tokens. Ordinary
  PRs only read because the workflow passes `remote:r`. Code that runs in a
  same-repo PR job can read `TURBO_TOKEN` from its environment and write
  anything. Anyone who can push a branch to this repository can already change
  the workflow, so the boundary is repository write access.
- **Signatures stop forged artifacts.** Turborepo rejects an artifact whose
  signature does not match `TURBO_REMOTE_CACHE_SIGNATURE_KEY` and runs the task.
  The key sits in the same environments as the token, so it protects against a
  leaked token, not against code that runs inside CI.
- **What a forged pass could do.** Tasks cache logs and small reports, never
  deployable output. A forged artifact could replay a pass for a broken check,
  not ship code.
- **Artifacts.** Logs hold absolute runner paths (`/home/runner/work/...`), but
  no commit SHA, branch name or secrets. Turborepo does not hash the commit
  or branch, and the secrets each task needs are pass-through, so they never
  change a hash.
- **Expiry.** The Worker runs its cleanup task daily at 03:00 UTC and
  deletes artifacts at least seven days old.

### Force CI to rerun a cached task

A passing result, flaky or not, replays until one of the task's inputs changes.
Rerunning the job replays it again. To make CI run it:

- Change an input of that task (see `turbo.json`), or
- Rotate `TURBO_REMOTE_CACHE_SIGNATURE_KEY` (see [Secret Rotation](./secret-rotation.md#rotate-the-turborepo-remote-cache-credentials)). Every stored artifact then fails verification, so every task runs once.

Locally, prefix the command with `TURBO_FORCE=true`.

### Turn the remote cache off

Delete any one of the four secrets, for example:

```bash
gh secret delete TURBO_TOKEN --repo DahliaWitt/braket-tickets
```

CI then runs every task on every run, and develop pushes repeat the merge
queue's work.

### Check the server

```bash
curl --fail-with-body "$TURBO_API/ping"
curl --fail-with-body -H "Authorization: Bearer $TURBO_TOKEN" "$TURBO_API/v8/artifacts/status"
```

`/ping` returns `pong`. `/v8/artifacts/status` returns `{"status":"enabled"}`;
a `401` means the token does not match the Worker's `TURBO_TOKEN` secret. While
the server is unreachable, Turborepo treats each lookup as a miss and runs the
task, so CI slows down but does not fail.

## Explain why a deploy was skipped

If an automatic deploy never started or the expected job is marked `skipped`, check these conditions first:

1. The parent `CI` run must have succeeded. A `develop` run that replays every check from the remote cache counts as a success (see [Two-step CI and the remote cache](#two-step-ci-and-the-remote-cache)).
2. The triggering event must be a branch push, not a pull request.
3. The branch must be `main` for production or `develop` for preview.
4. The separate deploy workflow must have started from `workflow_run`, not `workflow_dispatch`.
5. The deploy workflow's `deploy-context` job must have resolved the expected branch (`main` for production, `develop` for preview).
6. The automatic deploy path forces all deploy slices after CI success. Manual deploys can still use `force_all=false` for targeted recovery.

Automatic deploys force every deploy slice after CI succeeds. The slice detector is only relevant for manual recovery runs with `force_all=false`:

| Slice      | Files that trigger it                                                                                                                                  |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `backend`  | `backend/convex/**`, `convex.json`, `backend/package.json`, `backend/scripts/**`, `shared/**`, `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml` |
| `frontend` | `frontend/**`, `shared/**`, `package.json`, `pnpm-lock.yaml`                                                                                           |
| `backup`   | `ops/**` (production only)                                                                                                                             |

Manual targeted deploys also force all slices when their own orchestration changes:

- production: `.github/workflows/ci.yml` or `.github/workflows/deploy.yml`
- preview: `.github/workflows/ci.yml` or `.github/workflows/deploy-preview.yml`

If the wrong slice was skipped during a manual targeted run, fix the slice-detection logic in the workflow instead of force-running an unrelated deploy step.

## Restore a failed Convex deploy

Production uses `deploy-convex`; preview uses `deploy-convex-dev`. The production job sets `BRAKET_DEPLOY_ENV=production` before env sync so `backend/scripts/sync-env.ts` can distinguish the GitHub production environment from generic CI. Both jobs:

1. install dependencies
2. validate `ALLOW_LOCALHOST_CORS`
3. sync runtime env vars with `backend/scripts/sync-env.ts`
4. run `pnpm convex deploy` from the repo root

Common failure modes:

| Symptom                             | Verified cause path                                                                                                                       | Resolution                                                                                 |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `ALLOW_LOCALHOST_CORS` safety abort | workflow guard in `deploy.yml` / `deploy-preview.yml`                                                                                     | Set `ALLOW_LOCALHOST_CORS` false in the target GitHub environment                          |
| env sync step fails                 | `backend/scripts/sync-env.ts`, missing `BRAKET_DEPLOY_ENV=production`, or missing GitHub environment secret such as `TOKEN_DIGEST_SECRET` | Fix the workflow env, secret, or allowlist mismatch, then rerun the workflow               |
| `pnpm convex deploy` fails          | schema or function problem                                                                                                                | Follow [Convex Backend](./convex-backend.md)                                               |
| deploy key invalid                  | `CONVEX_DEPLOY_KEY` in GitHub environment                                                                                                 | Rotate the GitHub environment secret; it is not synced through the Convex runtime env path |

## Restore a failed frontend deploy

Production uses:

```bash
pnpm wrangler pages deploy dist/frontend/browser --project-name=braket-tickets-frontend --branch=main
```

Preview uses:

```bash
pnpm wrangler pages deploy dist/frontend/browser --project-name=braket-tickets-frontend --branch=develop
```

Build step differences:

- production runs `pnpm build`
- preview runs `pnpm build:preview`

Both build steps first export `SENTRY_RELEASE` as the checked-out commit's full SHA (`git rev-parse HEAD`), which becomes the frontend's Sentry release. See [Find the deploy behind an error](observability.md#find-the-deploy-behind-an-error).

Common failure modes:

| Symptom                         | Likely source                                                              | Resolution                                                                                                                                |
| ------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| build fails before Pages deploy | frontend build or injected env mismatch                                    | Reproduce from `frontend/` with the same build command, then fix code or the GitHub environment secret                                    |
| `wrangler pages deploy` fails   | `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` or Cloudflare Pages issue | Fix the GitHub environment secret or retry after confirming Cloudflare is healthy                                                         |
| preview URL seems wrong         | custom dev domain or direct Pages branch URL mismatch                      | Use `https://dev.community.braket.gay` as the canonical preview URL; check the direct Pages branch URL only to isolate Cloudflare routing |

## Run a manual deploy

Prefer the GitHub Actions deploy workflows for normal releases. Use these manual commands only when you need to recover a skipped or failed deploy and you have confirmed the target environment.

Deploys validate declared environment variables (`backend/convex/convex.config.ts`).
Always run the matching `sync:env:*` command before `convex deploy` — a deploy
against a deployment missing a required var (`SITE_URL`, `TOKEN_DIGEST_SECRET`)
fails with a `RequiredEnvironmentVariable` error. See
[docs/environment.md](../environment.md) for the rollout rule when adding new
required vars. CI deploys also write an audit message to the deployment's audit
log via `--message` (see `.github/workflows/deploy.yml`).

### Manually deploy Convex dev

The `stg` Doppler config maps to the GitHub `development` environment and the shared Convex dev deployment. `CONVEX_DEPLOY_KEY` selects the deployment, so do not add `--deployment` to these commands.

```bash
cd /Users/dwitt/Workspace/braket-tickets

DOPPLER_CONFIG=stg pnpm sync:env:dev
doppler run --project braket-tickets --config stg -- pnpm convex deploy
```

If a dev deploy is blocked by a schema narrowing and the team has decided to discard all dev data, clear the currently deployed data before deploying the narrowed schema:

```bash
cd /Users/dwitt/Workspace/braket-tickets

pnpm seed:dev:clear
doppler run --project braket-tickets --config stg -- pnpm convex deploy
pnpm seed:dev:fresh
```

Use `pnpm seed:dev:clear` for this recovery path. The script creates a short-lived token-gated seed session, clears the dev deployment through `backend/convex/seed/`, and removes `DEV_SEED`, `DEV_SEED_TOKEN`, and `DEV_SEED_EXPIRES_AT` before exiting.

Set `CONVEX_URL` to either `https://bright-swordfish-194.convex.cloud` or `https://data.dev.community.braket.gay`. Both identify the staging deployment. Before setting any seed variable, the script checks the deployment against the staging allowlist and requires a matching `dev:<deployment-name>|<token>` key.

If cleanup fails, run the Doppler commands the script prints before retrying or deploying. They omit `--deployment` because the validated `CONVEX_DEPLOY_KEY` selects the target.

### Manually deploy Angular preview

Preview deploys build with the `stg` Doppler config and publish to the `develop` Cloudflare Pages branch. The build needs frontend runtime variables from Doppler. The deploy step needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the shell, matching the GitHub `development` environment secrets.

```bash
cd /Users/dwitt/Workspace/braket-tickets

DOPPLER_CONFIG=stg pnpm --filter frontend build:preview
cd frontend
pnpm wrangler pages deploy dist/frontend/browser --project-name=braket-tickets-frontend --branch=develop
```

If the Cloudflare credentials are stored in Doppler for your local operator account, wrap only the deploy command:

```bash
doppler run --project braket-tickets --config stg -- pnpm wrangler pages deploy dist/frontend/browser --project-name=braket-tickets-frontend --branch=develop
```

### Manually deploy Angular production

Production deploys build with the `prd` Doppler config and publish to the `main` Cloudflare Pages branch. Confirm the production Convex URL and Stripe publishable key before deploying.

```bash
cd /Users/dwitt/Workspace/braket-tickets

DOPPLER_CONFIG=prd pnpm --filter frontend build
cd frontend
pnpm wrangler pages deploy dist/frontend/browser --project-name=braket-tickets-frontend --branch=main
```

Use the same Cloudflare credential rules as preview: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` must come from an approved secret source before the `wrangler pages deploy` command runs.

## Restore the backup service

The production deploy job `deploy-backup` runs `ops/docker-compose.yml` on the Whiterose host. The compose project is named `braket-ops` and has one service, `convex-backup`, which writes the scheduled Convex production export. The preview deploy does not touch this compose project.

The job passes the compose-consumed values from the Doppler-synced GitHub `production` environment into `docker compose`: `CONVEX_DEPLOY_KEY` and the backup interval, retention and file-storage settings.

Manual status check:

```bash
docker compose -f ops/docker-compose.yml ps
```

The job runs `up -d --build --remove-orphans convex-backup` when `ops/**` changes or the deploy forces all slices. It runs `up -d --remove-orphans convex-backup` to restore a missing or offline backup. Automatic deploys always rebuild.

Both commands target `convex-backup` so a manual deploy of an older commit cannot restart the retired log forwarder. If that commit still declares the forwarder, `--remove-orphans` leaves any existing forwarder container in place. The next backup deploy using a Compose file without that service removes it.

To remove a leftover container sooner, list the project's containers and remove it by name.

```bash
# Lists every container in the project, including ones the compose file no longer declares
docker compose -f ops/docker-compose.yml ps --all

docker rm --force <container-name>
```

Do not remove the `convex-backup` container this way: it is the only production database backup.

If backups are degraded, confirm the backup directory exists first:

```bash
ls -ld /mnt/user/appdata/braket-tickets/convex-backups
```

For backup failures, see [Restore backups](./observability.md#restore-backups).

## Roll back with a revert commit

If the revert removes custom-domain support and the environment has used custom hosts, **restore the default hosts before deploying the revert**. A code revert leaves the Convex canonical URLs and the Pages build secret in place. Older code can route production email to Ethereal, allow mock checkout on staging when `IS_TEST=true`, or send auth requests to the API host.

1. Keep the release that accepts both token issuers deployed. Set `CONVEX_URL` in Doppler (`stg` for staging, `prd` for production) back to the default HTTPS `.convex.cloud` URL and let Doppler sync it to the GitHub environment.
2. Start a new run of the matching deploy workflow with the dual-issuer release and `force_all=true`. Its env sync resets `CONVEX_CLOUD_URL` and `CONVEX_SITE_URL` to the [default hosts](./index.md#convex-deployments); confirm both on the deployment's settings page in the Convex dashboard.
3. In a fresh browser tab, verify that the WebSocket connects to the default `.convex.cloud` host, auth requests use `.convex.site`, and a signed-in request succeeds.
4. On the default `.convex.site` host, check that `/api/auth/convex/.well-known/openid-configuration` returns that host's HTTPS origin as `issuer`. Wait at least 15 minutes from confirmation before deploying a single-issuer release. This covers the [current Convex JWT lifetime](../../backend/convex/lib/better_auth.ts). An earlier downgrade can reject outstanding tokens even while the Better Auth session remains valid.

For any rollback, identify the bad commit, create a revert commit, and push it to the same branch. Let CI and the normal deploy workflow redeploy the reverted code.

Do not force-push or bypass the existing workflows.

## Run CI workflows locally with act

[`act`](https://github.com/nektos/act) runs GitHub Actions workflows locally inside Docker containers. It is useful for validating workflow syntax, testing job logic, and iterating on CI changes without pushing.

### Prerequisites

- Docker Desktop running
- `act` installed: `brew install act`

### Configuration

The repo ships three files:

| File                     | Tracked | Purpose                                                                                       |
| ------------------------ | ------- | --------------------------------------------------------------------------------------------- |
| `.actrc`                 | yes     | Default flags: maps `self-hosted` and `ubuntu-latest` to the custom `braket-act-runner` image |
| `.github/act/Dockerfile` | yes     | Extends `catthehacker/ubuntu:act-latest` with pinned pnpm installed via npm                   |
| `.act.secrets`           | no      | Local secrets (copy from `.act.secrets.example`)                                              |

On Apple Silicon Macs, `.actrc` sets `--container-architecture linux/amd64` so the x86_64 Docker images run under Rosetta emulation.

### Build the runner image

All CI jobs run on `ubuntu-latest`; `.actrc` maps that label to the custom image (and keeps a `self-hosted` mapping for the deploy workflows). The base `catthehacker/ubuntu:act-latest` image does not include pnpm, so a custom image is required:

```bash
docker build --platform linux/amd64 -t braket-act-runner:latest .github/act/
```

This only needs to be done once (or when the pnpm version in `package.json` changes).

### Create your secrets file

```bash
# Generate from Doppler (covers all CI jobs):
doppler secrets download --project braket-tickets --config stg --format env --no-file \
  | grep -E '^(RESEND_|EMAIL_|SMTP_|CONVEX_DEPLOY|CODECOV|STRIPE_SECRET_KEY|STRIPE_WEBHOOK)' > .act.secrets
```

### Common commands

```bash
# Dry-run: validate workflow structure without Docker
act -j e2e --dryrun -W .github/workflows/ci.yml

# Run a specific job
act -j lint -W .github/workflows/ci.yml --secret-file .act.secrets

# Run the E2E job (skips dependency gates)
act -j e2e -W .github/workflows/ci.yml --secret-file .act.secrets

# List all jobs in a workflow
act -l -W .github/workflows/ci.yml
```

### Known limitations

act is best suited for validating individual jobs (especially `lint`). Heavier jobs have constraints:

- **Apple Silicon OOM**: x86_64 emulation consumes significantly more memory. The Angular build (`build` job) is OOM-killed (exit 137) under default Docker Desktop memory limits. Increase Docker Desktop memory to 8+ GB or validate builds natively.
- **Codecov upload**: The `test` job's Codecov upload fails because act copies files instead of running `git clone`, so the container has no `.git` directory. The tests themselves pass — the failure is cosmetic.
- **Job dependencies**: act resolves `needs:` chains, so `-j e2e` also evaluates `e2e-check` and the conditional `e2e-shards` matrix first. If a dependency job fails (even for act-specific reasons), downstream jobs are skipped.
- **WebKit system deps**: The Playwright install step (`playwright install --with-deps`) installs OS packages via apt; this works but adds ~60s to startup.
- **Email secrets**: Email verification tests need Resend credentials in `.act.secrets`; SMTP credentials are fallback-only.

**Recommended workflow**: use `act -j lint` for workflow validation, and native `ALL_BROWSERS=true pnpm test:e2e` for browser coverage.

For faster iteration on E2E changes, use the native local runner instead of act:

```bash
# Run all smoke tests across all browsers (same scope as CI)
ALL_BROWSERS=true pnpm test:e2e

# Or with the serve/run split for repeated runs
pnpm test:e2e:serve
ALL_BROWSERS=true pnpm test:e2e:run --grep @smoke
```
