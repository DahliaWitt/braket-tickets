#!/usr/bin/env bash

# Validation script for Braket Tickets.
# Lint, typecheck, unit tests and the frontend build run as Turborepo tasks
# (see turbo.json), so a task whose inputs have not changed replays from the
# local cache instead of running again. Linked git worktrees share the main
# checkout's cache.

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SELF_PATH="${SCRIPT_DIR}/$(basename "${BASH_SOURCE[0]}")"

if [ -z "${CI:-}" ] && [ -z "${DOPPLER_INJECTED:-}" ]; then
  exec env DOPPLER_CONFIG=local pnpm exec tsx "${SCRIPT_DIR}/with-env.ts" "$SELF_PATH" "$@"
fi

# Clean up all background children on exit (SIGINT, SIGTERM, or normal).
cleanup() {
  kill $(jobs -p) 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup EXIT

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

print_success() { echo -e "${GREEN}✓${NC} $1"; }
print_error() { echo -e "${RED}✗${NC} $1"; }
print_info() { echo -e "${YELLOW}ℹ${NC} $1"; }
print_warn() { echo -e "${YELLOW}⚠${NC} $1"; }

command_exists() { command -v "$1" >/dev/null 2>&1; }

MODE=${1:-all}

# Timeout for each long-running command (in seconds). One Turborepo run covers
# every core check, so a cold run on a busy machine needs more than a single
# check did. `run` mode takes task names as arguments, so it reads the timeout
# from VALIDATE_TIMEOUT instead.
if [ "$MODE" = "run" ]; then
  shift
  RUN_TASKS=("$@")
  TIMEOUT=${VALIDATE_TIMEOUT:-1200}
else
  TIMEOUT=${2:-1200}
fi

cd "$PROJECT_ROOT"

export TURBO_TELEMETRY_DISABLED=1
export TURBO_NO_UPDATE_NOTIFIER=1

# Local validation builds need a URL even when no deployment is configured.
if [[ -z "${CI:-}" && -z "${CONVEX_URL:-}" && -z "${PROD_CONVEX_URL:-}" ]]; then
  export PROD_CONVEX_URL=https://placeholder.convex.cloud
fi

get_timeout_cmd() {
  if command_exists timeout; then
    echo "timeout"
  elif command_exists gtimeout; then
    echo "gtimeout"
  else
    echo ""
  fi
}

TIMEOUT_CMD=$(get_timeout_cmd)

run_with_timeout() {
  local cmd="$1"
  if [ -n "$TIMEOUT_CMD" ]; then
    # Run the command through a shell so inline env assignments and compound
    # commands survive timeout wrapping intact.
    "$TIMEOUT_CMD" "$TIMEOUT" bash -lc "$cmd"
  else
    eval "$cmd"
  fi
}

# Turborepo task sets. Each entry is a package script; turbo.json declares
# its inputs and env.
LINT_TASKS=(
  '//#lint:frontend'
  '//#lint:convex'
  '//#lint:other'
  'backend#check:authz-boundaries'
  '//#check:event-time-drift'
  '//#build:docs-manifest'
  '//#lint:ifttt'
)
TYPECHECK_TASKS=(typecheck 'backend#typecheck:scripts')
TEST_TASKS=('frontend#test' 'backend#test' '//#test:eslint-rules' '//#test:root')
GUARD_TASKS=('frontend#check:realtime' 'backend#check:logging')
BUILD_TASKS=('frontend#build')

# Fast (~25ms) guard so misspelled `validate.sh run <task>` arguments fail
# instead of exiting 0 as a Turborepo no-op.
validate_turbo_tasks() {
  node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const dirs = [".", "frontend", "backend", "shared", "scripts"];
    const byPkg = new Map();
    const allScripts = new Set();
    for (const dir of dirs) {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
      const scripts = new Set(Object.keys(pkg.scripts ?? {}));
      byPkg.set(dir === "." ? "//" : pkg.name, scripts);
      for (const s of scripts) allScripts.add(s);
    }
    const missing = [];
    for (const taskId of process.argv.slice(1)) {
      const idx = taskId.indexOf("#");
      if (idx > 0) {
        const pkg = taskId.slice(0, idx);
        const task = taskId.slice(idx + 1);
        if (!byPkg.get(pkg)?.has(task)) missing.push(taskId);
      } else if (!allScripts.has(taskId)) {
        missing.push(taskId);
      }
    }
    if (missing.length > 0) {
      console.error("Missing package.json script for Turborepo task(s): " + missing.join(", "));
      process.exit(1);
    }
  ' "$@"
}

# Usage: run_turbo <task>...
run_turbo() {
  validate_turbo_tasks "$@" || return 1
  local quoted=()
  local task
  for task in "$@"; do
    quoted+=("$(printf '%q' "$task")")
  done
  run_with_timeout "pnpm exec turbo run ${quoted[*]} --output-logs=new-only --log-order=grouped"
}

run_turbo_step() {
  local label="$1"
  shift
  print_info "${label}..."
  if ! run_turbo "$@"; then
    print_error "${label} failed"
    return 1
  fi
  print_success "${label} passed"
}

validate_convex_generated() {
  # Runs after the other checks: codegen rewrites backend/convex/_generated,
  # which typecheck and lint tasks read.
  run_turbo_step "Convex generated file freshness" '//#check:convex-generated'
}

validate_core_checks() {
  run_turbo_step "Lint, typecheck, unit tests and frontend build" \
    "${GUARD_TASKS[@]}" "${LINT_TASKS[@]}" "${TYPECHECK_TASKS[@]}" \
    "${TEST_TASKS[@]}" "${BUILD_TASKS[@]}" || return 1
  validate_convex_generated
}

collect_staged_change_flags() {
  HAS_STAGED_CHANGES=0
  HAS_STAGED_FRONTEND_CHANGES=0
  HAS_STAGED_CONVEX_CHANGES=0

  if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    return 1
  fi

  if git diff --cached --quiet; then
    return 0
  fi

  HAS_STAGED_CHANGES=1
  local staged_files
  staged_files=$(git diff --cached --name-only --diff-filter=ACM)

  while IFS= read -r file; do
    [ -z "$file" ] && continue

    if [[ "$file" =~ ^frontend/.*\.(ts|html|css|scss)$ ]]; then
      HAS_STAGED_FRONTEND_CHANGES=1
    fi
    if [[ "$file" =~ ^backend/convex/.*\.ts$ ]]; then
      HAS_STAGED_CONVEX_CHANGES=1
    fi
  done <<< "$staged_files"
}

validate_fast() {
  print_info "Fast validation (staged scope)..."

  if ! collect_staged_change_flags; then
    print_warn "Unable to inspect git staged files; running full fast checks."
    run_turbo_step "Realtime guard, lint and typecheck" 'frontend#check:realtime' "${LINT_TASKS[@]}" "${TYPECHECK_TASKS[@]}"
    return
  fi

  if [ "$HAS_STAGED_CHANGES" -eq 0 ]; then
    print_success "No staged files to validate"
    return
  fi

  local tasks=()
  if [ "$HAS_STAGED_FRONTEND_CHANGES" -eq 1 ]; then
    tasks+=('frontend#check:realtime' 'frontend#typecheck')
  fi
  if [ "$HAS_STAGED_CONVEX_CHANGES" -eq 1 ]; then
    tasks+=('backend#typecheck')
  fi

  if [ "${#tasks[@]}" -eq 0 ]; then
    print_success "No staged frontend/backend source changes"
    return
  fi

  run_turbo_step "Staged-scope checks" "${tasks[@]}"
}

validate_e2e() {
  cd "$PROJECT_ROOT"
  if ! command_exists pnpm; then
    print_error "pnpm not installed; skipping e2e"
    return 1
  fi
  # Builds with the E2E config (local Convex URL) and runs the full suite.
  # Replays from the Turborepo cache when no input has changed.
  run_turbo_step "E2E tests" 'frontend#test:e2e:full'
}

validate_e2e_affected() {
  cd "$PROJECT_ROOT"
  if ! command_exists pnpm; then
    print_error "pnpm not installed; skipping e2e"
    return 1
  fi
  print_info "Checking affected E2E tests via Turborepo..."
  local plan_json
  plan_json=$(pnpm exec tsx scripts/ci-plan.ts --tier pr --json) || {
    print_error "Failed to compute CI plan"
    return 1
  }

  local decision
  decision=$(node -e '
    const raw = process.argv[1];
    const plan = JSON.parse(raw.slice(raw.indexOf("{")));
    if (!plan.e2e) {
      console.log("SKIP");
    } else if (plan.e2eGrep !== "") {
      console.log("GREP");
      console.log(plan.e2eGrep);
    } else {
      console.log("FULL");
    }
  ' "$plan_json")

  local mode
  mode=$(printf '%s\n' "$decision" | head -n 1)

  if [ "$mode" = "SKIP" ]; then
    print_success "No E2E-affecting changes detected; skipping E2E"
    return 0
  fi

  if [ "$mode" = "GREP" ]; then
    local grep_pattern
    grep_pattern=$(printf '%s\n' "$decision" | tail -n +2 | head -n 1)
    print_info "Running affected E2E tests (E2E_GREP=${grep_pattern})..."
    E2E_GREP="$grep_pattern" validate_e2e
    return $?
  fi

  validate_e2e
}



case "$MODE" in
  lint)
    run_turbo_step "Lint" "${LINT_TASKS[@]}" || exit 1
    ;;
  typecheck)
    run_turbo_step "TypeScript type checking" "${TYPECHECK_TASKS[@]}" || exit 1
    ;;
  test)
    run_turbo_step "Unit tests" "${TEST_TASKS[@]}" || exit 1
    ;;
  build)
    run_turbo_step "Frontend build" "${BUILD_TASKS[@]}" || exit 1
    ;;
  e2e)
    validate_e2e || exit 1
    ;;
  affected)
    validate_e2e_affected || exit 1
    ;;
  all)
    validate_core_checks || exit 1
    validate_e2e_affected || exit 1
    ;;
  core)
    validate_core_checks || exit 1
    ;;
  full)
    validate_core_checks || exit 1
    # E2E tests build with E2E config (local Convex URL) and run tests
    validate_e2e || exit 1
    ;;
  fast)
    validate_fast || exit 1
    ;;
  run)
    if [ "${#RUN_TASKS[@]}" -eq 0 ]; then
      print_error "run mode needs at least one Turborepo task"
      exit 1
    fi
    run_turbo_step "Turborepo tasks: ${RUN_TASKS[*]}" "${RUN_TASKS[@]}" || exit 1
    ;;
  *)
    print_error "Unknown mode: $MODE"
    echo "Usage: $0 [lint|typecheck|test|build|e2e|affected|all|core|full|fast] [timeout_seconds]"
    echo "       $0 run <turbo-task>...   (timeout from VALIDATE_TIMEOUT)"
    echo ""
    echo "Modes:"
    echo "  lint       - Run lint tasks only"
    echo "  typecheck  - Run TypeScript type checking only"
    echo "  test       - Run unit tests only (frontend, convex, ESLint rules, root Vitest)"
    echo "  build      - Run the frontend production build only"
    echo "  e2e        - Build with E2E config and run E2E tests"
    echo "  affected   - Run affected E2E tests only"
    echo "  all        - Run core + affected E2E (default)"
    echo "  core       - Run lint + typecheck + tests + build + Convex codegen freshness"
    echo "  full       - Run core + the full E2E suite"
    echo "  fast       - Run staged-scope realtime guard + typecheck(s)"
    echo "  run        - Run the named Turborepo tasks (used by CI)"
    exit 1
    ;;
esac

print_success "Validation completed"
exit 0
