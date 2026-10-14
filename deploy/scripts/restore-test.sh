#!/usr/bin/env bash
# Restore test (quarterly, docs/runbooks/reprise-apres-sinistre.md §3): restores a dump into a temporary database of the
# running db container, prints sanity counts next to the live ones, then drops the temporary database.
#
#   restore-test.sh <deployment root> [dump file]
#
# Without a file, the newest daily-*.dump or pre-*.dump of <root>/backups is used. An age-encrypted copy (*.age, e.g.
# fetched back from the off-site remote) is decrypted with the identity file AGE_IDENTITY into a temporary file.
# Nothing is written to the production database.
set -euo pipefail
umask 077

root="${1:?Deployment root required}"
[[ "$root" =~ ^/[a-zA-Z0-9/_-]+$ && "$root" != / ]] || { echo 'Invalid deployment root' >&2; exit 2; }
[[ -d "$root/backups" ]] || { echo "No backups directory in $root" >&2; exit 2; }
project="${COMPOSE_PROJECT:-mdp}"
[[ "$project" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || { echo 'Invalid COMPOSE_PROJECT' >&2; exit 2; }

dump="${2:-}"
if [[ -z "$dump" ]]; then
  dump=$(find "$root/backups" -maxdepth 1 -type f \( -name 'daily-*.dump' -o -name 'pre-*.dump' \) -printf '%T@ %p\n' | sort -rn | head -n 1 | cut -d' ' -f2-)
  [[ -n "$dump" ]] || { echo 'No dump found' >&2; exit 1; }
fi
[[ -f "$dump" && -s "$dump" ]] || { echo "Dump not found or empty: $dump" >&2; exit 2; }

container=$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=db")
[[ -n "$container" && "$container" != *$'\n'* ]] || { echo 'Exactly one running db container expected' >&2; exit 1; }

plain="$dump"
decrypted=""
target="mdp_restore_test_$(date -u +%Y%m%d%H%M%S)"
created=0
cleanup() {
  [[ -n "$decrypted" ]] && rm -f "$decrypted"
  if (( created )); then
    docker exec "$container" sh -c 'dropdb -U "$POSTGRES_USER" --if-exists "$1"' sh "$target" || echo "Could not drop $target: drop it by hand" >&2
  fi
}
trap cleanup EXIT

if [[ "$dump" == *.age ]]; then
  command -v age >/dev/null || { echo 'age is not installed' >&2; exit 1; }
  [[ -n "${AGE_IDENTITY:-}" && -f "$AGE_IDENTITY" ]] || { echo 'AGE_IDENTITY (identity file) is required for an .age dump' >&2; exit 2; }
  decrypted=$(mktemp "$root/backups/.restore-XXXXXX")
  age -d -i "$AGE_IDENTITY" -o "$decrypted" "$dump"
  plain="$decrypted"
fi

echo "Restoring $(basename "$dump") ($(wc -c < "$plain") bytes) into $target"
started=$(date +%s)
docker exec "$container" sh -c 'createdb -U "$POSTGRES_USER" "$1"' sh "$target"
created=1
docker exec -i "$container" sh -c 'pg_restore -U "$POSTGRES_USER" -d "$1" --no-owner --exit-on-error' sh "$target" < "$plain"
echo "Restore duration: $(( $(date +%s) - started )) s"

counts="SELECT 'schema_version', max(version) FROM schema_migrations
UNION ALL SELECT 'submissions', count(*)::text FROM submissions
UNION ALL SELECT 'datasets', count(*)::text FROM datasets
UNION ALL SELECT 'indicator_aggregates', count(*)::text FROM indicator_aggregates
UNION ALL SELECT 'users', count(*)::text FROM users
UNION ALL SELECT 'last_audit_event', max(occurred_at)::text FROM audit_events"
query() {
  docker exec -i "$container" sh -c 'psql -U "$POSTGRES_USER" -d "${1:-$POSTGRES_DB}" -X -A -t -F "|" -v ON_ERROR_STOP=1' sh "$1" <<< "$counts"
}
restored=$(query "$target")
live=$(query "")
[[ "$restored" == *"submissions|"* ]] || { echo 'Sanity query returned nothing' >&2; exit 1; }
printf '%-22s %-28s %s\n' 'check' 'restored' 'live'
join -t '|' <(sort <<< "$restored") <(sort <<< "$live") | while IFS='|' read -r name a b; do printf '%-22s %-28s %s\n' "$name" "$a" "$b"; done
echo "Restore test OK ($(basename "$dump")). Record date, size, duration and counts in ClickUp (list 06)."
