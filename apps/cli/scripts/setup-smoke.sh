#!/usr/bin/env bash
# Runs part 1 of docs/setup.md with the given image, so the guide keeps
# working. When a command here has to change, the guide does too.
set -euo pipefail

cd "$(dirname "$0")/../../../deploy"
if [ -e .env ]; then
  echo "setup-smoke.sh: deploy/.env exists; this script would replace it" >&2
  exit 1
fi
cp simulated-bank/example.env .env
echo "KONTOR_IMAGE=$1" >>.env
export COMPOSE_PROGRESS=quiet
trap 'docker compose --profile "*" down --volumes; rm .env' EXIT

reader() { docker compose run --rm -T kontor "$@"; }
bank() { docker compose run --rm -T kontor-bank "$@"; }

docker compose run --rm -T migrate
# A login wants a terminal, which script provides.
script --quiet --return --command 'docker compose run --rm kontor-bank login' /dev/null
bank sync | jq -e '.outcome == "ok"'
reader transactions | jq -e '.transactions | length == 8'
id=$(bank propose-payment --invoice 'invoice 4711' --payee 'Stadtwerke Köln' \
  --iban DE02370501980001802057 --amount 89.99 --reference 'Rechnung 4711' \
  --from DE15370501980001234567 | jq -er .payment.id)
bank approve-payment --id "$id" --iban DE02370501980001802057 --amount 89.99 |
  jq -e '.payment.status == "executed"'
bank sync | jq -e '.transactionsAdded == 1'
reader transactions --text 'Rechnung 4711' | jq -e '.transactions | length == 1'
