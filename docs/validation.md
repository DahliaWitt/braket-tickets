---
title: Validation
category: Development
order: 2
description: Layered validation — automatic and manual checks
access: public
---

# Validation Workflow

This project uses layered validation: automatic checks run continuously, manual checks run before marking work complete.

## Automatic (No Action Required)

| Layer                 | Trigger      | Blocks? | Details                                                              |
| --------------------- | ------------ | ------- | -------------------------------------------------------------------- |
| VS Code TypeScript    | As you type  | No      | Red squiggles in Problems panel                                      |
| Pre-commit hook       | `git commit` | Yes     | Staged-scope frontend + Convex typecheck (cached)                    |
| Pre-merge-commit hook | `git merge`  | Yes     | Full `validate.sh all`: lint, typecheck, tests, build, affected E2E  |
| GitHub Actions CI     | Push / PR    | Yes     | Lint, tests, Stripe contracts, builds, E2E; replays unchanged checks |

**Setup**: Git hooks are installed automatically by Husky when you run `pnpm install`.

## Manual (Run Explicitly)

### Full Validation (before marking tasks complete)

```bash
pnpm validate               # lint + typecheck + tests + build + Convex codegen freshness
./scripts/validate.sh all   # pnpm validate + Turborepo-affected E2E
./scripts/validate.sh full  # pnpm validate + full E2E suite (all specs, cached)
./scripts/validate.sh fast   # staged-scope realtime guard + typecheck(s)
./scripts/validate.sh test   # unit tests only (frontend, convex, ESLint rules, root Vitest)
pnpm ci:plan --tier pr   # inspect which CI jobs and E2E scope will run for this branch
TURBO_FORCE=true pnpm validate  # rerun every check, ignoring cached results
```

`pnpm validate` replays any check whose inputs have not changed since it last
passed. See [Cached checks](#cached-checks-turborepo).

### Unit Tests

```bash
pnpm test:unit       # All unit suites through Turborepo (cached, fast-fail)
pnpm test:convex     # Backend only
pnpm test:convex:sandbox  # Stripe sandbox contract lane (requires sandbox env vars)
pnpm test:frontend   # Frontend only
```

### E2E Tests

Use the serve/run split when iterating (avoids ~30s cold start per run):

```bash
# One-shot (cold start — use for single validation only)
pnpm test:e2e

# Iterative (start servers once, run tests repeatedly)
pnpm test:e2e:serve              # Start backend + frontend, keep alive
pnpm test:e2e:run --grep "test"  # Run against already-running servers
```

Do NOT run `npx playwright test` directly — it bypasses the backend harness.

### Affected CI & E2E Plan (Turborepo)

`scripts/ci-plan.ts` queries Turborepo's task-input graph (`turbo query affected` with `affectedUsingTaskInputs: true`) so local validation and CI use the same `turbo.json` inputs:

```bash
pnpm ci:plan --tier pr        # Print affected CI jobs and E2E selection
pnpm ci:plan --base origin/main --json
./scripts/validate.sh affected   # Skip if unaffected, run edited specs, or run cached E2E
```

This is also used by `validate.sh all` and the pre-merge-commit hook.

### Browser Testing

```bash
cd frontend && pnpm start
# Open http://localhost:4200
```

## validate.sh Modes

Every mode runs its checks as Turborepo tasks, in parallel, and stops at the
first failure. `affected` and the E2E step of `all` ask `scripts/ci-plan.ts`
which E2E scope applies: unaffected changes skip E2E, and affected runs execute
through Turborepo (`E2E_GREP` for `@smoke`/edited specs, or full) so warm passes
replay from the local cache.

| Mode        | What it runs                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------------- |
| `lint`      | ESLint scopes, file coupling (ifttt-lint), authz boundary, event-time drift and docs frontmatter checks |
| `fast`      | Staged-scope realtime guard + typecheck(s)                                                              |
| `typecheck` | Typecheck for every package                                                                             |
| `test`      | Frontend, Convex, ESLint rule and root Vitest suites                                                    |
| `build`     | Frontend production build                                                                               |
| `e2e`       | Full E2E suite against an E2E build (cached)                                                            |
| `affected`  | Affected E2E tests only                                                                                 |
| `core`      | lint + typecheck + tests + build + guards, then Convex codegen freshness                                |
| `all`       | core + Turborepo-affected E2E                                                                           |
| `full`      | core + full E2E suite                                                                                   |
| `run`       | The Turborepo tasks named after it; CI uses it. Timeout from `VALIDATE_TIMEOUT`                         |

## Cached checks (Turborepo)

`scripts/validate.sh` runs checks with [Turborepo](https://turborepo.dev). Each
check is a package script, and `turbo.json` lists the files and environment
variables it reads. Turborepo hashes those inputs. When a check passed before
with the same hash, it replays the stored log instead of running again.

- **Shared across worktrees.** Linked git worktrees use the main checkout's
  `.turbo/cache`, so a check one worktree passed replays in another with the same
  files. Leave `cacheDir` unset in `turbo.json`; setting it turns sharing off.
- **Mostly pass/fail and logs.** Most tasks cache only their result and log.
  Three CI tasks also cache a small report (see [CI tasks](#ci-tasks)). No
  task caches the app bundle, so a cache hit never restores `dist/browser`.
- **Packages.** `frontend`, `backend`, `shared` (`@braket/shared`) and
  `scripts` (`@braket/scripts`) are workspace packages.
  Their `package.json` dependencies record which packages read which. The
  frontend reads `backend` only through `backend/convex/_generated`.
- **Strict env.** A task sees only the env vars `turbo.json` declares for it,
  plus Turborepo's built-in pass-through list (`PATH`, `HOME`, `CI`, `GITHUB_*`
  and others). Vars in `env` and `globalEnv` change the hash. Vars in a
  `passThroughEnv` list reach the task without changing it.
- **The production build skips spec, story and `e2e/` edits.** `frontend#build`
  leaves those files out of its inputs. `frontend#typecheck` still compiles them
  with the same `tsconfig.app.json`, so a type error in them still fails
  validation.
- **Full E2E suite.** `frontend#test:e2e:full` builds the app with the E2E
  config, starts a local Convex backend and runs every spec. It replays when
  the app, specs, Playwright config, Convex functions, `shared/`, the E2E
  harness scripts and the hashed env vars are unchanged. Three things follow:
  - A flaky pass stays cached until an input changes. Run
    `TURBO_FORCE=true ./scripts/validate.sh e2e` to rerun it.
  - Turbo hashes `E2E_GREP` and `E2E_SHARD` separately. Filtered runs, each
    full-suite shard and unsharded runs have distinct cache entries.
  - Secrets in its `passThroughEnv` list, such as `RESEND_API_KEY`, reach the
    run but do not change the hash. Changing one does not rerun the suite.
  - The cached log holds no commit SHA or branch name, but it does hold
    absolute local paths printed by the harness.
- **Signed remote artifacts.** `remoteCache.signature` is on. When a remote
  cache is configured, Turborepo signs each artifact it uploads with
  `TURBO_REMOTE_CACHE_SIGNATURE_KEY` and treats an artifact with a missing or
  wrong signature as a miss, so the task runs. Local runs use no remote cache.
  CI uses one; see [Remote cache in CI](#remote-cache-in-ci).
- **Not cached:** `lint:ifttt`, because it reads the git diff against
  `BASE_SHA`.

### CI tasks

CI runs these tasks in addition to the `validate.sh` lists. Run any of them
locally with `./scripts/validate.sh run <task>`.

| Task                            | What it runs                               | Cached with the log                                            |
| ------------------------------- | ------------------------------------------ | -------------------------------------------------------------- |
| `frontend#test:coverage`        | Frontend Vitest suite with `--coverage`    | `frontend/coverage/coverage-final.json`                        |
| `backend#test:coverage`         | Convex Vitest suite with `--coverage`      | `backend/coverage/coverage-final.json`                         |
| `frontend#build:ci`             | `pnpm build --stats-json`, then size-limit | `dist/frontend/browser-stats.json`, `reports/bundle-size.json` |
| `frontend#build-storybook`      | Storybook build                            | Nothing                                                        |
| `backend#test:stripe-contracts` | Stripe sandbox contract tests              | Nothing                                                        |

A cache hit restores the coverage files, so Codecov still gets a report.

The Stripe keys and sandbox account ID reach `backend#test:stripe-contracts`
without changing its hash. A passing contract run replays until the backend
sources change, even if the sandbox account changes. Run it with
`TURBO_FORCE=true ./scripts/validate.sh run backend#test:stripe-contracts` to
check the sandbox itself.

### Remote cache in CI

CI shares one cache across runs through a self-hosted
[turborepo-remote-cache](https://github.com/AdiRishi/turborepo-remote-cache)
Worker on Cloudflare. The Worker keeps artifacts in a private R2 bucket for seven days.
`.github/workflows/ci.yml` sets
`TURBO_CACHE` for every job:

| Run                                                 | `TURBO_CACHE`          |
| --------------------------------------------------- | ---------------------- |
| Push to `develop` or `main`                         | `local:rw,remote:rw`   |
| Merge-queue PR (`mergify/merge-queue/*`)            | `local:rw,remote:rw`   |
| Other same-repo PR                                  | `local:rw,remote:r`    |
| Fork PR, Renovate PR, or any `TURBO_*` secret unset | `local:rw` (no remote) |

With no remote, every task runs on the runner's empty local cache. A missing
secret never fails the run. A push to `develop` can replay the queue's passing
tasks when their inputs match and the stored signatures verify.

Each Playwright runner first probes the cache with `E2E_REPLAY_ONLY=1`. Full-suite
shards probe their own `E2E_SHARD` key; filtered PR runs (`E2E_GREP` non-empty)
probe every full-suite shard (`E2E_GREP=""` with `E2E_SHARD=1/2` and `2/2`)
because ordinary PRs are read-only and writers only populate full-suite shards.
A cache hit replays the cached pass. On a miss, `scripts/e2e.ts` exits immediately,
and that runner installs browsers and runs its selection. A dry run can report
a remote `HIT` without checking the artifact's signature.

Setup, secrets and risks: [Deployment & CI runbook](runbooks/deployment-ci.md#turborepo-remote-cache).

### Add or change a check

1. Add the command as a script in the package that owns the files it reads.
   Root-level checks go in the root `package.json`.
2. Declare the task in `turbo.json` with every file and env var it reads. Prefer
   `$TURBO_DEFAULT$` or a `dependsOn` on another package's `sources` or
   `transit` task: those follow `.gitignore`. Explicit globs do not, so a glob
   such as `shared/**` also hashes `shared/.turbo/` logs unless you exclude them.
3. Add the task to the matching list in `scripts/validate.sh` and `scripts/ci-plan.ts`.
   `scripts/check-turbo-tasks.test.ts` fails `//#test:root` if a referenced task
   has no package script or `turbo.json` declaration. Without that guard, `turbo`
   would skip the task and still exit 0.
4. Prove the inputs: make a breaking edit in each file the check reads and
   confirm `pnpm validate` reruns the check and fails.

No app task reads the repo-root `docs/` tree while the help center is off
(`HELP_CENTER_ENABLED` in `frontend/src/app/features/help/help-center.config.ts`).
The help-center manifest that `scripts/build-docs-manifest.ts` writes under
`frontend/public/docs/` never reaches the bundle, because
`frontend/scripts/help-center-shipping.ts` leaves `docs/` out of
`.generated-public`. So a runbook edit reruns neither `frontend#build` nor
`frontend#test:e2e:full`. The `//#build:docs-manifest` lint task builds the
manifest from `docs/**` and `frontend/public/docs/**`, so malformed frontmatter
still fails validation. If the help center turns on, add
`$TURBO_ROOT$/docs/**` and `$TURBO_ROOT$/scripts/build-docs-manifest.ts` to the
inputs of `frontend#build`, `frontend#build:ci` and `frontend#test:e2e:full`, and
remove `!**/*.md` from `frontend#test:e2e:full`.

## CI Structure

```
ci.yml
├── plan (Turborepo task-input affected query — gates every job below)
│   ├── lint (affected Convex codegen, ESLint scopes, ifttt-lint, typecheck, logging)
│   │   └── stripe-contracts (affected Stripe sandbox contract tests)
│   ├── test (affected root, ESLint rule, frontend coverage, Convex coverage + Codecov)
│   ├── build (affected frontend production build with stats + size-limit)
│   ├── storybook (affected Storybook build)
│   ├── e2e-shards (two parallel runners for full affected E2E runs)
│   └── e2e (checks both shards or runs filtered PR `@smoke`/edited-spec E2E)
├── ci-gate (single required status check: passes on success or skipped)
└── merge-queue-gate (merge-queue drafts only; enforces two-step full E2E)
```

CI runs `plan` first (`scripts/ci-plan.ts`) using Turborepo's task-input graph
(`affectedUsingTaskInputs: true`), so unaffected jobs never boot a runner. Jobs
that do run execute Turborepo tasks through `./scripts/validate.sh` and replay
matching hashes from the [remote cache](#remote-cache-in-ci).

**Job Details**:

- `plan`: Queries `turbo query affected` against the PR/push diff and outputs which jobs and task subsets apply (temporarily keeps display name `E2E Gate` until branch protection cuts over to `CI Gate`).
- `lint`: Runs `//#lint:ifttt` plus only the affected `//#check:convex-generated`, ESLint scopes, typechecks, and `backend#check:logging`.
- `test`: Runs only the affected unit suites (`//#test:root`, `//#test:eslint-rules`, `frontend#test:coverage`, `backend#test:coverage`) and uploads emitted coverage to Codecov.
- `stripe-contracts`: Runs `backend#test:stripe-contracts` when backend code changed; needs `plan` and `lint`.
- `e2e-shards`: Splits full affected E2E runs across two runners (`PW_WORKERS=2` + isolated local Convex backend each).
- `e2e`: Reports `E2E Tests`. Requires both shards on full runs, runs `@smoke` / edited specs on ordinary `develop` PRs, or skips when `frontend#test:e2e:full` is unaffected.
- `ci-gate`: Runs `if: always()` and passes when `plan` succeeds and every downstream job is `success` or `skipped`.
- `merge-queue-gate`: Runs only on `mergify/merge-queue/*` drafts and fails if `plan` failed or any job failed or was cancelled. The `develop` queue rule requires it, so no PR merges on reduced PR E2E checks (see [Two-step CI](runbooks/deployment-ci.md#two-step-ci-and-the-remote-cache)).

## Troubleshooting

**Pre-commit hook not running**: Re-run `pnpm install` to let Husky reinstall hooks, then verify `.husky/` directory exists and hooks are executable.

**TypeScript errors not showing**: Reload VS Code window (`Cmd+Shift+P` → "Reload Window").
