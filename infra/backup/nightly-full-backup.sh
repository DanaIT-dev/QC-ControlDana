#!/bin/bash
# Nightly full backup. Does not stop application containers and does not
# touch backup files outside /opt/qc-control/backups/nightly.
set -euo pipefail
umask 077

ROOT="${NIGHTLY_ROOT:-/opt/qc-control/backups/nightly}"
KEY_FILE="${BACKUP_KEY_FILE:-/opt/qc-control/secrets/backup.key}"
POSTGRES_CONTAINER="${POSTGRES_CONTAINER:-docker-postgres-1}"
API_CONTAINER="${API_CONTAINER:-docker-api-1}"
STATUS_DIR="${NIGHTLY_STATUS_DIR:-/var/lib/qc-backup}"
RUNNER="${NIGHTLY_RUNNER:-/opt/qc-control/backup-runner}"
WORK="$ROOT/work"
STARTED_EPOCH="$(date +%s)"

mkdir -p "$ROOT" "$STATUS_DIR"
chmod 700 "$ROOT"
chmod 755 "$STATUS_DIR"
exec 9>"$ROOT/.schedule.lock"
if ! flock -n 9; then
  printf '%s\n' '{"event":"nightly_backup_skipped","reason":"already-running"}'
  exit 0
fi

cleanup_work() {
  if [[ -d "$WORK" ]]; then
    find "$WORK" -type f -exec shred -u {} + 2>/dev/null || true
    rm -rf "$WORK"
  fi
  rm -f "$SECRET_ENV"
}
SECRET_ENV="$(mktemp)"
trap cleanup_work EXIT
trap 'exit 1' TERM INT
rm -rf "$WORK"

write_status() {
  local ok="$1"
  local reason="$2"
  local size="${3:-0}"
  local objects="${4:-0}"
  local finished="$5"
  python3 - "$STATUS_DIR/status.json" "$ok" "$reason" "$size" "$objects" "$STARTED_EPOCH" "$finished" <<'PY'
import json, sys
path, ok, reason, size, objects, started, finished = sys.argv[1:]
previous = {}
try:
    with open(path, encoding="utf-8") as handle:
        previous = json.load(handle)
except FileNotFoundError:
    previous = {}
now = int(finished)
payload = {
    "ok": ok == "1",
    "reason": reason,
    "sizeBytes": int(size),
    "objectCount": int(objects),
    "durationSeconds": max(0, now - int(started)),
    "freeBytes": int(previous.get("freeBytes") or 0),
    "lastAttemptEpoch": now,
    "timezone": "Europe/Minsk",
}
if ok == "1":
    payload["lastSuccessEpoch"] = now
    payload["integrity"] = "ok"
    payload["encryption"] = "ok"
    payload["rotation"] = "ok"
else:
    payload["lastSuccessEpoch"] = previous.get("lastSuccessEpoch")
    payload["integrity"] = "failed" if reason == "integrity" else previous.get("integrity")
    payload["encryption"] = previous.get("encryption")
    payload["rotation"] = previous.get("rotation")
with open(path, "w", encoding="utf-8") as handle:
    json.dump(payload, handle)
    handle.write("\n")
PY
  chmod 644 "$STATUS_DIR/status.json"
}

fail() {
  write_status 0 "$1" 0 0 "$(date +%s)"
  printf '%s\n' "{\"event\":\"nightly_backup_failed\",\"reason\":\"$1\"}" >&2
  exit 1
}

available="$(df -B1 --output=avail "$ROOT" | tail -n 1 | tr -d ' ')"
python3 - "$STATUS_DIR/status.json" "$available" <<'PY'
import json, sys
path, free = sys.argv[1:]
try:
    with open(path, encoding="utf-8") as handle:
        payload = json.load(handle)
except FileNotFoundError:
    payload = {}
payload["freeBytes"] = int(free)
with open(path, "w", encoding="utf-8") as handle:
    json.dump(payload, handle)
    handle.write("\n")
PY
if [[ "$available" -lt 5368709120 ]]; then
  fail "disk-space"
fi
if [[ ! -f "$KEY_FILE" ]]; then
  fail "missing-key"
fi
key_bytes="$(wc -c < "$KEY_FILE" | tr -d ' ')"
if [[ "$key_bytes" -lt 16 ]]; then
  fail "missing-key"
fi
case "$KEY_FILE" in
  "$ROOT"/*) fail "key-inside-backup" ;;
esac

mkdir -p "$WORK"
chmod 700 "$WORK"
if ! docker exec "$POSTGRES_CONTAINER" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom' > "$WORK/dump.custom"; then
  fail "postgresql"
fi
chmod 600 "$WORK/dump.custom"
if ! docker exec -i "$POSTGRES_CONTAINER" pg_restore -l < "$WORK/dump.custom" > "$WORK/toc.txt"; then
  fail "integrity"
fi
if ! grep -q 'TABLE DATA' "$WORK/toc.txt"; then
  fail "integrity"
fi
if ! docker exec "$POSTGRES_CONTAINER" sh -c 'pg_dumpall -U "$POSTGRES_USER" --globals-only' > "$WORK/globals.sql"; then
  fail "postgresql"
fi
chmod 600 "$WORK/globals.sql"
if ! grep -q 'ROLE' "$WORK/globals.sql"; then
  fail "integrity"
fi
cat > "$WORK/inventory.sql" <<'SQL'
SELECT coalesce(json_agg(json_build_object('key', "objectKey", 'sha256', sha256, 'actId', "actId", 'defectItemId', "defectItemId")), '[]'::json)
FROM attachments
WHERE "objectKey" IS NOT NULL;
SQL
if ! docker exec -i "$POSTGRES_CONTAINER" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -Atf -' < "$WORK/inventory.sql" > "$WORK/inventory.json"; then
  fail "postgresql"
fi
chmod 600 "$WORK/inventory.json"
git_sha="$(git -c safe.directory=/opt/qc-control/app -C /opt/qc-control/app rev-parse HEAD 2>/dev/null || echo unknown)"
migration="$(docker exec "$POSTGRES_CONTAINER" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT migration_name FROM _prisma_migrations ORDER BY finished_at DESC LIMIT 1;"')"
image="$(docker inspect "$API_CONTAINER" --format '{{.Config.Image}}')"
python3 - "$WORK/metadata.json" "$git_sha" "$migration" "$image" <<'PY'
import json, sys
path, git_sha, migration, image = sys.argv[1:]
with open(path, "w", encoding="utf-8") as handle:
    json.dump({
        "gitSha": git_sha,
        "migration": migration,
        "image": image,
        "database": "sgr_registry",
        "bucket": "sgr-attachments",
        "schedule": "03:00 Europe/Minsk",
        "retention": 1,
    }, handle)
PY
chmod 600 "$WORK/metadata.json"

network="$(docker inspect docker-object-storage-1 --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}')"
runtime="$(docker inspect "$API_CONTAINER" --format '{{.Config.Image}}')"
docker exec "$API_CONTAINER" node -e 'process.stdout.write("S3_ACCESS_KEY_ID="+process.env.S3_ACCESS_KEY_ID+"\nS3_SECRET_ACCESS_KEY="+process.env.S3_SECRET_ACCESS_KEY+"\nS3_ENDPOINT="+process.env.S3_ENDPOINT+"\nS3_BUCKET="+process.env.S3_BUCKET+"\nS3_REGION="+(process.env.S3_REGION||"us-east-1")+"\n")' > "$SECRET_ENV"
chmod 600 "$SECRET_ENV"

if ! docker run --rm --user 0 --network "$network" --entrypoint node \
  --env-file "$SECRET_ENV" \
  -e NIGHTLY_ROOT=/backup \
  -e BACKUP_KEY_FILE=/run/secrets/backup.key \
  -e BACKUP_KEY_ID="${BACKUP_KEY_ID:-nightly-1}" \
  -e NIGHTLY_DUMP=/work/dump.custom \
  -e NIGHTLY_GLOBALS=/work/globals.sql \
  -e NIGHTLY_INVENTORY=/work/inventory.json \
  -e NIGHTLY_METADATA=/work/metadata.json \
  -e NIGHTLY_DELETE_PREVIOUS="${NIGHTLY_DELETE_PREVIOUS:-true}" \
  -v "$ROOT:/backup" \
  -v "$WORK:/work:ro" \
  -v "$KEY_FILE:/run/secrets/backup.key:ro" \
  -v "$RUNNER:/runner:ro" \
  "$runtime" /runner/nightly-full-backup.mjs > "$WORK/result.json"; then
  fail "backup"
fi
chmod 600 "$WORK/result.json"
size="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["sizeBytes"])' "$WORK/result.json")"
objects="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["objectCount"])' "$WORK/result.json")"
write_status 1 "ok" "$size" "$objects" "$(date +%s)"
cat "$WORK/result.json"
