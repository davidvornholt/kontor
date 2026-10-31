#!/usr/bin/env bash
# Runs the image as prod-1 does: arbitrary users, a read-only root, no
# capabilities. DATABASE_URL names an empty database whose user may switch to
# Kontor's roles. The sync before any login must skip without contacting the
# bank, and the door must refuse sync.
set -euo pipefail

image=$1
url=$DATABASE_URL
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
