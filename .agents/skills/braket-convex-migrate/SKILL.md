---
name: braket-convex-migrate
description: Use for Braket Tickets schema migrations and backfills, including field removal, renames, type changes and newly required fields. Load with convex-migrate or convex-migrate-rehearse.
---

# Convex migrations in Braket Tickets

These rules override upstream `convex-migrate` and `convex-migrate-rehearse` for this repository.

Convex validates existing documents on deploy. For a narrowing change, widen the schema and ship the migration in one PR. Narrow it in a later PR after the migration finishes on each affected deployment.

Adding an optional field alone skips this rollout. Still update every full-document return validator for the table and any seed helpers that use the field. See `backend/convex/AGENTS.md` and `backend/convex/testing/AGENTS.md`.

## 1. Widen

Deploy a schema that accepts both the old and the new shape.

- For a removal or rename, make the old field optional. For a rename, add the new field as optional too.
- For a type change, use `v.union(oldType, newType)` with the two value validators. If either shape allows the field to be absent, use `v.optional(v.union(oldType, newType))` until narrowing.
- Code writes the new shape and reads both, falling back to the old field.
- Update the full-doc return validators and seed helpers listed in `backend/convex/AGENTS.md` (Traps We Have Hit) and `backend/convex/testing/AGENTS.md`.

Done when `pnpm typecheck:convex` and `pnpm test:convex` pass with the widened schema.

## 2. Migrate

Pick the shape by target:

- **Dev only**, when the old shape never reached `main`, so prod holds no such rows (the `stg` Doppler config targets the dev deployment): write a one-shot `internalMutation`, run it, and delete its source. Do not keep dev one-shots as future prod migrations; prod gets its own design.
- **Prod**: define it with `migrations.define` in `backend/convex/migrations.ts`. Add it to a `migrations.runner([...])` when it belongs to a set, as `runTokenDigestBackfills` does. Cover it in `backend/convex/migrations.test.ts`: dry run commits nothing, a real run converts legacy rows, and a second run changes nothing.

Writing `migrateOne`:

- Return the patch. `{field: undefined}` removes a field because the key is built inside the migration. `undefined` is dropped from function arguments, so a patch passed in from outside loses the key.
- To drop several fields at once, use `ctx.db.replace` with a whitelist of fields.
- Return `{}` for rows that need nothing, so a rerun is a no-op.

For a `migrations.define` backfill, run against dev from the repo root. `dryRun: true` runs one batch and then throws, so nothing commits:

```bash
DOPPLER_CONFIG=stg pnpm exec tsx scripts/with-env.ts pnpm convex run migrations:<name> '{"dryRun":true}'
DOPPLER_CONFIG=stg pnpm exec tsx scripts/with-env.ts pnpm convex run migrations:<name>
DOPPLER_CONFIG=stg pnpm exec tsx scripts/with-env.ts pnpm convex run --component migrations lib:getStatus
```

A human runs the production backfill. Add it to the backfill table in `docs/runbooks/convex-backend.md` and file a Linear ticket for the production run.

## 3. Narrow

For a dev-only mutation, verify that no legacy rows remain on dev. For a production backfill, wait for `lib:getStatus` to report completion on both dev and production.

After verification:

- Apply the final field name, type and optionality. Remove obsolete fields.
- Remove the fallback reads added in step 1.

Done when the narrowed schema deploys to dev without "extra field" or "missing required field" errors.
