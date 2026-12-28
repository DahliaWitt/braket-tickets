# Convex Backend

This folder has two jobs:

- root files in `convex/` hold infra and configuration (`schema.ts`, `http.ts`, `crons.ts`, etc.)
- feature directories define registered Convex functions with thin orchestration
- internal subdirectories hold shared logic, validators, and private feature implementations

## Verify Before Proposing or Coding

Your training data for Convex is outdated. Before proposing a design or fix, or writing code:

- Read `node_modules/convex/docs/what-to-use-when.md` and the relevant guide under `node_modules/convex/docs/`, and cite what they say before recommending a backend pattern.
- Treat upstream skills as examples. Check commands and code against the installed CLI, package docs and local source. Resolve `convex/` paths under `backend/convex/`. Report missing tools or data before drawing conclusions from an audit.
- Follow `docs/runbooks/convex-backend.md` for backups and restores. Verify the source and target before any transfer. Upstream skills grant no permission to access production, change secrets, clear shared data or send logs to another service.
- Keep Better Auth, the Stripe SDK, `convex/lib/access.ts`, Doppler with `process.env`, NAS backups and Sentry/Axiom when upstream skills suggest alternatives.
- Read an installed component's README and source under `backend/node_modules/@convex-dev/<name>/` or `backend/node_modules/@djpanda/convex-authz/` before proposing or writing custom code around it. Components install under `backend/node_modules/`, not the root `node_modules/`.
- Read `convex/schema.ts` for local schema and indexes
- Use Convex MCP tools (`tables`, `functionSpec`) to verify live deployment state

## Structure Contract

Follow these rules so we do not recreate god files:

- Keep registered Convex exports in feature modules (e.g. `convex/events/*.ts`, `convex/stripe/*.ts`, `convex/payments/*.ts`)
- Do not add new domain API files at the Convex root. Create or extend a feature folder instead.
- Keep top-level API files thin: registration, auth, argument validation, return validation, and orchestration only
- Do not put large helper blocks, validator catalogs, read-model builders, or pricing/refund math in top-level API files
- Put domain-only logic in `convex/lib/<domain>/**` or `convex/<feature>/_impl/**`
- Put shared cross-domain utilities in `convex/lib/**`
- Do not import one registered-function module from another registered-function module
- Do not import another feature's `/_impl/**` (private implementation). The ESLint rules enforce this.
- Repeated literal unions and return-shape fragments must be centralized instead of redefined across files
- Provider-specific payment helpers belong in `convex/lib/stripe.ts`; fee rates and fee math belong in `shared/pricing/fees.ts`, which the event editor also reads
- When a top-level file starts mixing multiple concerns, extract before it becomes a god file
- Use `takeFromQuery(...)` for bounded async-iterable reads and `collectAllQueryUnsafe(...)` only for deliberate full scans
- If a full scan remains necessary, keep it in a helper with a comment explaining why an exact full read is required

## Convex-Specific Rules

- All public-facing endpoints use bare `query()` / `mutation()` with handler-level auth checks
- Authorization has three layers: `convex/lib/authz.ts` (role/relation state), `convex/lib/access.ts` (all authorization decisions), and handlers (call access.ts only)
- Auth composition rule: use `requireUser(ctx)` to resolve the caller, then pass the caller id to access checks (`requireX` / `canX`). Prefer `const {_id: callerId} = await requireUser(ctx);` when only the id is needed. Keep new feature code on this direct composition pattern instead of adding wrapper helper surfaces.
- Feature code imports `convex/lib/access.ts` for all `can*` and `require*` authorization checks — never `authz.ts` directly for access decisions
- Access module functions use verb-first naming: `canViewEvent`, `requireViewEvent`, `canEditEvent`, `requireEditEvent`. Follow this convention when adding new access functions.
- Only `convex/lib/authz.ts` may call `components.authz.*`; only authz-management modules (membership, magic links, admin invites) may call `addMember`/`removeMember`/`grantRole`/`revokeRole`
- Enumeration helpers (`listOrganizerMembers`, `countOrganizerMembers`, `listCommunityAdminIds`, `getCommunityMembers`, `getUserCommunities`) in `authz.ts` are data queries, not authorization decisions — direct import is permitted
- Visibility helpers (`isPubliclyVisible`, `isOpenAccess`) live in `convex/lib/access.ts`. Read-model code may import these directly from `access.ts` for filtering and display purposes.
- Do not inline visibility checks, permission checks, or trust resolution in handlers — use the matching `access.ts` function
- Internal-only code should continue to use `internalQuery` / `internalMutation` where appropriate
- Always define argument validators for every function
- Keep return validators explicit and reuse shared validator primitives when possible
- Prefer indexed queries with `withIndex(...)`; avoid `.filter((q) => ...)`
- Use `v.null()` instead of relying on `undefined`
- Keep TypeScript strict and never use `any`
- Never edit `convex/_generated/` by hand. After changing the schema or a function's name, args, or returns, run `pnpm check:convex-generated` and commit the files it rewrites. It exits 1 if they were stale, and passes on a second run. It uses the `stg` Doppler config but does not change the code running there.

## Traps We Have Hit

Each of these shipped a bug or broke CI once.

- **Errors:** throw expected failures through `convex/lib/errors.ts` (`throwAppError` and its helpers). Production redacts every error message to "Server Error", so the client branches on `error.data.code` and shows `error.data.message` via `frontend/src/app/core/utils/error-message.utils.ts`.
- **Return validators are exhaustive:** a handler that returns `{...doc}` fails at runtime once a row carries a field its `returns:` validator lacks, and typecheck does not catch it. Validators for internal functions that return a raw document should spread `systemFields('<table>')` and the table's shared `*Fields` object, which `schema.ts` also passes to `defineTable`, so they cannot fall behind (see `internalUserValidator`). Validators for public functions list their fields with `pick(...)` or by hand, never `omit(...)`, so a new column is not exposed by default. After adding a schema field, update the ones whose handler returns the whole document: `grep -rnE "_creationTime: v.number\(\)|systemFields\(" backend/convex --include='*.ts'` finds them (skip `_generated` and tests).
- **Compound index order:** a prefix query on `['userId', 'status']` sorts by `status`, then `_creationTime`. Replacing a single-field index with a compound one changes what `.order('desc').first()` returns.
- **Retried mutations** (webhooks, workpool, scheduler): fetch the entity, then the idempotency guard, then validation, then business logic. The "already done" return stays first so a retry is always cheap and safe.
- **State change plus side effect:** patch state and enqueue the email or refund in the same mutation. Check skip conditions before `guardEmailDedup` (`convex/lib/email_dedup.ts`), because the guard claims the dedup slot when it runs.
- **Dependencies in queries and mutations:** Convex bundles them with the `browser` export condition, while Vitest resolves `node`. Before importing a package into non-`"use node"` code, compare the `browser` and `node` entries in its `exports` map; green tests do not prove the bundle works.

## PII Handling

Use `logger` from `convex/lib/logger.ts` for backend logging.
Do not use raw `console.log/info/warn/error` in Convex runtime code.
The logger sanitizes sensitive keys and common PII patterns in free-form strings
(email, phone, SSN, card-like values).

## Testing

Tests live in `convex/**/*.test.ts` (edge-runtime environment).
Use `convexTest()`, `t.run()`, `t.mutation()`, and `t.query()` rather than Playwright.
Backend logic tests do not belong in `frontend/e2e/`.
`convex/testing/vitest.setup.ts` mocks `createAuth` to throw, so `t.fetch` works for non-auth routes and `/api/auth/*` CORS preflight (via `registerRoutesLazy`), while `/api/auth/*` GET/POST handler tests need `vi.unmock('../lib/better_auth')` as in `convex/auth/better_auth_router.test.ts`. Handler-level tests with a mocked ActionCtx (as in `convex/http/communities.test.ts`) remain preferred when testing individual handlers in isolation.
Run targeted backend checks while iterating:

- `pnpm typecheck:convex`
- `pnpm lint:convex`
- `pnpm test:convex`

## Test Data Maintenance

When you modify `convex/schema.ts` or any validator file in `convex/lib/validators/`
or `convex/lib/**/validators.ts`, check whether test seed data needs updating.

See `backend/convex/testing/AGENTS.md` for the full patterns. Seed helpers live in
`convex/testing/**` (the `api.testing.*` namespace) and should be updated in the same
change when schema/validator changes affect required fields or enum vocabularies.

Schema changes that remove a field, make one required, or change its type: use the
`braket-convex-migrate` skill.

## Debugging

Use Convex MCP tools:

- `data` to inspect live data
- `runOneoffQuery` to test queries safely
- `logs` to debug execution issues
- `insights` to find functions hitting read limits or OCC write conflicts
