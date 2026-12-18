---
name: convex-migrate
description: Use when a Convex schema change would reject existing documents (removing a field, making a field required, changing a field's type, renaming) or when existing rows need a backfill. Covers widen-migrate-narrow ordering, `@convex-dev/migrations` in this repo, and the dev versus prod rollout.
---

# Convex Migrate

Convex validates every existing document against the schema on deploy, so a narrowing change ships as three steps: **widen**, **migrate**, **narrow**. Widen and the migration code ship in one PR; narrow ships in a later PR, after the migration has run everywhere. An additive optional field needs none of this; follow the seed-helper rule in `backend/convex/testing/AGENTS.md` and stop.

## 1. Widen

Deploy a schema that accepts both the old and the new shape.

- Removing or renaming: keep the old field as `v.optional(...)`, and add the new field as `v.optional(...)`.
- Changing a field's type in place: widen it to `v.union(oldValidator, newValidator)`.
- Code writes the new shape and reads both, falling back to the old field.
- Update the full-doc return validators and seed helpers listed in `backend/convex/AGENTS.md` (Traps We Have Hit) and `backend/convex/testing/AGENTS.md`.

Done when `pnpm typecheck:convex` and `pnpm test:convex` pass with the widened schema.

## 2. Migrate

Pick the shape by target:

- **Dev only**, when the old shape never reached `main`, so prod holds no such rows (the `stg` Doppler config targets the dev deployment): a one-shot `internalMutation` is enough. Run it, then delete its source. Do not keep dev one-shots as future prod migrations; prod gets its own design.
- **Prod**: define it with `migrations.define` in `backend/convex/migrations.ts`. Add it to a `migrations.runner([...])` when it belongs to a set, as `runTokenDigestBackfills` does. Cover it in `backend/convex/migrations.test.ts`: dry run commits nothing, a real run converts legacy rows, a second run changes nothing.

Writing `migrateOne`:

- Return the patch. `{field: undefined}` removes a field, because the key is built inside the migration. `undefined` is dropped from function arguments, so a patch passed in from outside loses the key.
- To drop several fields at once, use `ctx.db.replace` with a whitelist of fields.
- Return `{}` for rows that need nothing, so a rerun is a no-op.

Run against dev from the repo root. `dryRun: true` runs one batch and then throws, so nothing commits:

```bash
DOPPLER_CONFIG=stg pnpm exec tsx scripts/with-env.ts pnpm convex run migrations:<name> '{"dryRun":true}'
DOPPLER_CONFIG=stg pnpm exec tsx scripts/with-env.ts pnpm convex run migrations:<name>
DOPPLER_CONFIG=stg pnpm exec tsx scripts/with-env.ts pnpm convex run --component migrations lib:getStatus
```

A human runs prod. Add a row for the migration to the backfill table in `docs/runbooks/convex-backend.md` (Run a safe schema migration), and file a Linear ticket for the prod run.

Done when `lib:getStatus` reports the migration finished on every deployment that holds real data.

## 3. Narrow

Only after step 2 is finished on dev and prod:

- Remove the old field from the schema, or make the new field required.
- Remove the fallback reads added in step 1.

Done when the narrowed schema deploys to dev without "extra field" or "missing required field" errors.
