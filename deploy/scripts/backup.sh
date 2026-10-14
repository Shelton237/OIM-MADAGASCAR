#!/usr/bin/env bash
# Daily PostgreSQL backup of the production stack (docs/runbooks/reprise-apres-sinistre.md).
#
#   backup.sh <deployment root>          e.g. backup.sh /opt/oim-madagascar   (run by cron, as a Docker-capable account)
#
# 1. pg_dump -Fc inside the running db container -> <root>/backups/daily-<UTC time>.dump (checked with pg_restore --list).
# 2. Optional off-site copy: RCLONE_REMOTE (e.g. "offsite:mdp-backups"), always encrypted with age for AGE_RECIPIENT
#    (an age public key, or a file of recipients). Plain dumps never leave the server.
# 3. Retention on the server: the BACKUP_KEEP_DAILY newest daily dumps (14) and the BACKUP_KEEP_PRE newest pre-deployment
#    dumps written by deploy.sh (5). Off-site retention (BACKUP_OFFSITE_KEEP_DAYS) only when set.
# 4. BACKUP_HEARTBEAT_URL (healthchecks.io style): pinged at start (/start), on success (URL) and on failure (/fail).
#
# Settings come from the environment, or from <root>/deploy/backup.env (KEY=VALUE lines, only the keys below are read;
# keep it mode 600). No secret is printed.
set -euo pipefail
umask 077

root="${1:?Deployment root required}"
[[ "$root" =~ ^/[a-zA-Z0-9/_-]+$ && "$root" != / ]] || { echo 'Invalid deployment root' >&2; exit 2; }
[[ -d "$root" ]] || { echo "Deployment root not found: $root" >&2; exit 2; }

settings="$root/deploy/backup.env"
if [[ -f "$settings" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ ^(AGE_RECIPIENT|RCLONE_REMOTE|BACKUP_HEARTBEAT_URL|BACKUP_KEEP_DAILY|BACKUP_KEEP_PRE|BACKUP_OFFSITE_KEEP_DAYS|COMPOSE_PROJECT)=(.*)$ ]] || continue
    key="${BASH_REMATCH[1]}"
    value="${BASH_REMATCH[2]}"
    # The environment wins over the file.
    if [[ -z "${!key:-}" ]]; then export "$key=$value"; fi
  done < "$settings"
fi

keep_daily="${BACKUP_KEEP_DAILY:-14}"
keep_pre="${BACKUP_KEEP_PRE:-5}"
project="${COMPOSE_PROJECT:-mdp}"
heartbeat="${BACKUP_HEARTBEAT_URL:-}"
[[ "$keep_daily" =~ ^[1-9][0-9]*$ && "$keep_pre" =~ ^[0-9]+$ ]] || { echo 'BACKUP_KEEP_DAILY / BACKUP_KEEP_PRE must be integers' >&2; exit 2; }
[[ "$project" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || { echo 'Invalid COMPOSE_PROJECT' >&2; exit 2; }
[[ -z "$heartbeat" || "$heartbeat" =~ ^https://[^[:space:]]+$ ]] || { echo 'BACKUP_HEARTBEAT_URL must be an https URL' >&2; exit 2; }
if [[ -n "${RCLONE_REMOTE:-}" && -z "${AGE_RECIPIENT:-}" ]]; then
  echo 'RCLONE_REMOTE is set without AGE_RECIPIENT: refusing to copy an unencrypted dump off the server' >&2; exit 2
fi
[[ -z "${BACKUP_OFFSITE_KEEP_DAYS:-}" || "$BACKUP_OFFSITE_KEEP_DAYS" =~ ^[1-9][0-9]*$ ]] || { echo 'BACKUP_OFFSITE_KEEP_DAYS must be an integer' >&2; exit 2; }

ping() {
  [[ -n "$heartbeat" ]] || return 0
  curl -fsS -m 10 --retry 3 -o /dev/null "$heartbeat$1" || echo "Heartbeat ping failed ($1)" >&2
}

command -v flock >/dev/null
mkdir -p "$root/backups"
exec 8>"$root/.backup.lock"
flock -n 8 || { echo 'Another backup is running' >&2; exit 1; }

partial=""
encrypted=""
on_exit() {
  local status=$?
  [[ -n "$partial" ]] && rm -f "$partial"
  [[ -n "$encrypted" ]] && rm -f "$encrypted"
  if (( status != 0 )); then
    echo "Backup FAILED (exit $status)" >&2
    ping /fail
  fi
}
trap on_exit EXIT
ping /start

container=$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=db")
[[ -n "$container" && "$container" != *$'\n'* ]] || { echo 'Exactly one running db container expected' >&2; exit 1; }

started=$(date +%s)
file="$root/backups/daily-$(date -u +%Y%m%dT%H%M%SZ).dump"
partial="$file.partial"
docker exec -i "$container" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$partial"
test -s "$partial"
# A truncated or corrupt archive fails here, before it replaces anything.
docker exec -i "$container" pg_restore --list < "$partial" > /dev/null
mv "$partial" "$file"
partial=""
size=$(wc -c < "$file")
echo "Database backup saved: $file ($size bytes, $(( $(date +%s) - started )) s)"

if [[ -n "${RCLONE_REMOTE:-}" ]]; then
  command -v age >/dev/null || { echo 'age is not installed' >&2; exit 1; }
  command -v rclone >/dev/null || { echo 'rclone is not installed' >&2; exit 1; }
  encrypted="$file.age"
  if [[ -f "$AGE_RECIPIENT" ]]; then age -R "$AGE_RECIPIENT" -o "$encrypted" "$file"; else age -r "$AGE_RECIPIENT" -o "$encrypted" "$file"; fi
  rclone copyto --quiet "$encrypted" "${RCLONE_REMOTE%/}/$(basename "$encrypted")"
  rm -f "$encrypted"
  encrypted=""
  echo "Encrypted copy sent to the off-site remote"
  if [[ -n "${BACKUP_OFFSITE_KEEP_DAYS:-}" ]]; then
    rclone delete --quiet --min-age "${BACKUP_OFFSITE_KEEP_DAYS}d" --include 'daily-*.dump.age' "${RCLONE_REMOTE%/}"
  fi
fi

# Retention: newest first by modification time; only files written by this script and by deploy.sh are considered.
prune() {
  local pattern=$1 keep=$2
  find "$root/backups" -maxdepth 1 -type f -name "$pattern" -printf '%T@ %p\n' | sort -rn | tail -n +$((keep + 1)) | cut -d' ' -f2- |
    while IFS= read -r old; do rm -f -- "$old"; echo "Removed old backup: $old"; done
}
prune 'daily-*.dump' "$keep_daily"
prune 'pre-*.dump' "$keep_pre"
find "$root/backups" -maxdepth 1 -type f -name '*.partial' -mmin +1440 -delete

ping ""
echo 'Backup completed'
