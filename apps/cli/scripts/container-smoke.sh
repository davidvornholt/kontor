#!/usr/bin/env bash
# Runs the image as the server does: arbitrary users, a read-only root, no
# capabilities. DATABASE_URL names an empty database whose user may switch to
# Kontor's roles. The sync before any login must skip without contacting the
# bank, and the door must refuse sync. The web page must start on a read-only
# root and turn away a browser without a session.
set -euo pipefail

image=$1
url=$DATABASE_URL
# The web page listens on the host network, so a busy machine can move it.
web_port=${KONTOR_SMOKE_WEB_PORT:-3999}
run() {
  docker run --rm --network host --read-only \
    --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m \
    --cap-drop ALL --security-opt no-new-privileges \
    --env HOME=/tmp "$@"
}
for _ in 1 2; do
  run --user 2030:2030 --env DATABASE_URL="$url" "$image" kontor migrate
done
reader="$url?options=-c%20role%3Dkontor_reader"
status=$(run --user 2032:2032 --env DATABASE_URL="$reader" "$image" kontor status --json)
test "$(jq -er .approvalNeeded <<<"$status")" = true
run --user 2032:2032 --env DATABASE_URL="$reader" \
  --env SSH_ORIGINAL_COMMAND='totals --group-by month' \
  "$image" kontor door | jq -e '.totals == []'
refused=0
run --user 2032:2032 --env DATABASE_URL="$reader" --env SSH_ORIGINAL_COMMAND=sync \
  "$image" kontor door || refused=$?
test "$refused" = 2
sync=$(run --user 2031:2031 --env DATABASE_URL="$url?options=-c%20role%3Dkontor_sync" \
  "$image" kontor sync)
test "$(jq -er .outcome <<<"$sync")" = skipped

secrets=$(mktemp -d)
trap 'rm -rf "$secrets"' EXIT
printf 'container-smoke-auth-secret-of-at-least-32-characters' >"$secrets/auth"
printf 'container-smoke-client-secret' >"$secrets/client"
chmod 0755 "$secrets" && chmod 0644 "$secrets/auth" "$secrets/client"
web=$(docker run --detach --rm --network host --read-only \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m \
  --cap-drop ALL --security-opt no-new-privileges \
  --env HOME=/tmp --user 2032:2032 \
  --volume "$secrets:/run/secrets/kontor-web:ro" \
  --env DATABASE_URL="$reader" \
  --env HOSTNAME=127.0.0.1 --env PORT="$web_port" \
  --env KONTOR_WEB_URL="http://127.0.0.1:$web_port" \
  --env KONTOR_WEB_AUTH_SECRET_FILE=/run/secrets/kontor-web/auth \
  --env KONTOR_WEB_GITHUB_CLIENT_ID=container-smoke \
  --env KONTOR_WEB_GITHUB_CLIENT_SECRET_FILE=/run/secrets/kontor-web/client \
  --env KONTOR_WEB_GITHUB_ACCOUNT_ID=1 \
  "$image" kontor-web)
trap 'docker stop "$web" >/dev/null; rm -rf "$secrets"' EXIT
for _ in $(seq 60); do
  curl -fsS "http://127.0.0.1:$web_port/api/healthz" >/dev/null 2>&1 && break
  sleep 1
done
test "$(curl -fsS "http://127.0.0.1:$web_port/api/healthz")" = ok
headers=$(curl -sS -o /dev/null -D - "http://127.0.0.1:$web_port/")
grep -Eiq '^HTTP/[0-9.]+ 307' <<<"$headers"
grep -iq '^location: /sign-in' <<<"$headers"
curl -fsS "http://127.0.0.1:$web_port/sign-in" | grep -q 'Sign in with GitHub'
