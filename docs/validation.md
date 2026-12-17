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

| Layer                 | Trigger      | Blocks? | Details                                                                 |
| --------------------- | ------------ | ------- | ----------------------------------------------------------------------- |
| VS Code TypeScript    | As you type  | No      | Red squiggles in Problems panel                                         |
| Pre-commit hook       | `git commit` | Yes     | Staged-scope frontend + Convex typecheck (cached)                       |
| Pre-merge-commit hook | `git merge`  | Yes     | Full `validate.sh all`: lint, typecheck, tests, build, LLM-selected E2E |
| GitHub Actions CI     | Push / PR    | Yes     | Lint, unit tests, Stripe sandbox contracts, build; affected E2E on PRs  |

**Setup**: Git hooks are installed automatically by Husky when you run `pnpm install`.

## Manual (Run Explicitly)

### Full Validation (before marking tasks complete)

```bash
pnpm validate               # lint + typecheck + tests + build + Convex codegen freshness
./scripts/validate.sh all   # pnpm validate + LLM-selected E2E (local) or affected E2E (CI)
./scripts/validate.sh full  # pnpm validate + full E2E suite (all specs, cached)
./scripts/validate.sh fast   # staged-scope realtime guard + typecheck(s)
./scripts/validate.sh test   # unit tests only (frontend, convex, ESLint rules, root Vitest)
pnpm affected-e2e            # LLM-selected E2E only (standalone, requires Claude CLI)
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

### LLM-Selected E2E (Local)

Uses Claude (Sonnet) to analyze the git diff and select only affected specs:

```bash
pnpm affected-e2e              # Select + print command
pnpm affected-e2e --run        # Select + run (requires serve running)
pnpm affected-e2e --base main  # Diff against specific ref
```

This is also used by `validate.sh all` locally (and the pre-merge-commit hook).
If the `claude` CLI is unavailable, E2E is skipped locally — CI catches regressions.

For agent-driven runs, use `pnpm affected-e2e` directly. The selector owns its
Claude prompt inline; there is no separate Claude slash command to maintain.

### Browser Testing

```bash
cd frontend && pnpm start
# Open http://localhost:4200
```

## validate.sh Modes

Every mode runs its checks as Turborepo tasks, in parallel, and stops at the
first failure. The exceptions are `affected` and the E2E step of `all`: they
pick specs from the git diff, so they always run.

| Mode        | What it runs                                                                          |
| ----------- | ------------------------------------------------------------------------------------- |
| `lint`      | ESLint scopes, file coupling (ifttt-lint), authz boundary and event-time drift checks |
| `fast`      | Staged-scope realtime guard + typecheck(s)                                            |
| `typecheck` | Typecheck for every package                                                           |
| `test`      | Frontend, Convex, ESLint rule and root Vitest suites                                  |
| `build`     | Frontend production build                                                             |
| `e2e`       | Full E2E suite against an E2E build (cached)                                          |
| `affected`  | Affected E2E tests only                                                               |
| `core`      | lint + typecheck + tests + build + guards, then Convex codegen freshness              |
| `all`       | core + LLM-selected E2E (local) / affected E2E (CI)                                   |
| `full`      | core + full E2E suite                                                                 |

## Cached checks (Turborepo)

`scripts/validate.sh` runs checks with [Turborepo](https://turborepo.dev). Each
check is a package script, and `turbo.json` lists the files and environment
variables it reads. Turborepo hashes those inputs. When a check passed before
with the same hash, it replays the stored log instead of running again.

- **Shared across worktrees.** Linked git worktrees use the main checkout's
  `.turbo/cache`, so a check one worktree passed replays in another with the same
  files. Leave `cacheDir` unset in `turbo.json`; setting it turns sharing off.
- **Only pass/fail and logs are cached.** No task stores build output, so a
  cache hit never restores `dist/`.
- **Packages.** `frontend`, `backend`, `shared` (`@braket/shared`), `ops`
  (`@braket/ops`) and `scripts` (`@braket/scripts`) are workspace packages.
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
  the app, specs, Playwright config, Convex functions, `shared/`, root `docs/`,
  the E2E harness scripts and the hashed env vars are unchanged. Three things
  follow:
  - A flaky pass stays cached until an input changes. Run
    `TURBO_FORCE=true ./scripts/validate.sh e2e` to rerun it.
  - Secrets in its `passThroughEnv` list, such as SMTP credentials, reach the
    run but do not change the hash. Changing one does not rerun the suite.
  - The cached log holds no commit SHA or branch name, but it does hold
    absolute local paths printed by the harness.
- **Signed remote artifacts.** `remoteCache.signature` is on. When a remote
  cache is configured, Turborepo signs each artifact it uploads with
  `TURBO_REMOTE_CACHE_SIGNATURE_KEY` and treats an artifact with a missing or
  wrong signature as a miss. Without a remote cache, the setting does nothing.
- **Not cached:** `lint:ifttt`, because it reads the git diff against
  `BASE_SHA`.

### Add or change a check

1. Add the command as a script in the package that owns the files it reads.
   Root-level checks go in the root `package.json`.
2. Declare the task in `turbo.json` with every file and env var it reads. Prefer
   `$TURBO_DEFAULT$` or a `dependsOn` on another package's `sources` or
   `transit` task: those follow `.gitignore`. Explicit globs do not, so a glob
   such as `shared/**` also hashes `shared/.turbo/` logs unless you exclude them.
3. Add the task to the matching list at the top of `scripts/validate.sh`.
   `scripts/check-turbo-tasks.ts` fails validation if a listed task has no
   script. Without that check, `turbo` would skip the task and still exit 0.
4. Prove the inputs: make a breaking edit in each file the check reads and
   confirm `pnpm validate` reruns the check and fails.

The production `build` does not run `scripts/build-docs-manifest.ts`, so
`frontend#build` does not read the repo-root `docs/` tree. `build:e2e` does run
it, so `frontend#test:e2e:full` hashes `$TURBO_ROOT$/docs/**`. If the production
build starts running the manifest, add the same glob to `frontend#build`.

## CI Structure

```
ci.yml
├── lint (ESLint + tsc + Convex generated files + sanitized logging + file coupling)
│   └── stripe-contracts (runs against Stripe sandbox)
├── test (frontend + convex unit suites)
├── build (frontend production build with bundle analysis)
├── e2e-check (affected test detector)
│   └── e2e (conditional on e2e-check output)
```

**Job Details**:

- `lint`: Runs lint, typecheck, Convex sanitized logging, and file coupling checks (ifttt-lint). Convex generated-file freshness is handled by the separate `check:convex-generated` step in this job, and only runs in non-fork CI contexts; forked pull requests skip it.
- `stripe-contracts`: Runs `pnpm test:convex:sandbox` against Stripe sandbox; needs `lint` to pass
- `e2e-check`: Detects affected E2E tests; needs `lint`, `test`, and `build` to pass
- `e2e`: Runs only if `e2e-check` determines tests are needed

## Troubleshooting

**Pre-commit hook not running**: Re-run `pnpm install` to let Husky reinstall hooks, then verify `.husky/` directory exists and hooks are executable.

**TypeScript errors not showing**: Reload VS Code window (`Cmd+Shift+P` → "Reload Window").
