#!/bin/sh
# Forwards Stripe sandbox webhooks to the local `pnpm dev` backend.
# Run from the repo root, after `pnpm dev` is ready:
#   doppler run --project braket-tickets --config local -- sh .agents/skills/verify/scripts/stripe-listen.sh
set -eu

case "${STRIPE_SECRET_KEY:-}" in
  sk_test_*) ;;
  *) echo "STRIPE_SECRET_KEY is not a test key. Stopping." >&2; exit 1 ;;
esac
export STRIPE_API_KEY="$STRIPE_SECRET_KEY"

# The CLI signs events with its own secret, not the one in Doppler, so the local
# backend rejects every event until it has the CLI's secret.
secret=$(stripe listen --print-secret)
for name in STRIPE_WEBHOOK_SECRET STRIPE_WEBHOOK_SECRET_CONNECT; do
  printf '%s' "$secret" | node_modules/.bin/convex env set "$name" \
    --admin-key "$(cat .convex-local/.admin-key)" --url http://127.0.0.1:3210
done

# The CLI prints the signing secret on startup, so mask it.
stripe listen --skip-update \
  --forward-to http://127.0.0.1:3211/stripe/webhook \
  --forward-connect-to http://127.0.0.1:3211/stripe/connect-webhook 2>&1 |
  sed -u 's/whsec_[A-Za-z0-9]*/whsec_***/g'

# The pipe hides the CLI's exit code, and the listener should never end by itself.
echo "stripe listen stopped" >&2
exit 1
