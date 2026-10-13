#!/usr/bin/env bash
# Run from an extracted, CI-validated release. Secrets remain in root/deploy/.env.
set -euo pipefail
umask 077

root="${1:?Deployment root required}"
commit="${2:?Commit required}"
prefix="${3:?Registry prefix required}"
[[ "$root" =~ ^/[a-zA-Z0-9/_-]+$ && "$root" != / ]]
[[ "$commit" =~ ^[0-9a-f]{40}$ ]]
[[ "$prefix" =~ ^ghcr\.io/[a-z0-9._/-]+$ ]]
release="$root/releases/$commit"
test -f "$root/deploy/.env"
test -f "$release/deploy/docker-compose.prod.yml"
command -v flock >/dev/null
exec 9>"$root/.deploy.lock"
flock -n 9 || { echo 'Another deployment is running'; exit 1; }
docker compose version

# Keep a manifest with immutable image digests for each successful release.
# The registry wrapper provides temporary credentials when invoked by GitHub Actions.
manifest="$release/images.pending.env"
: > "$manifest"
for service in web worker tools; do
  image="$prefix-$service:sha-$commit"
  docker pull "$image"
  digest=$(docker image inspect --format '{{index .RepoDigests 0}}' "$image")
  [[ "$digest" == "$prefix-$service@sha256:"* ]]
  printf '%s_IMAGE=%s\n' "${service^^}" "$digest" >> "$manifest"
done

compose=(docker compose --project-name mdp --project-directory "$release/deploy"
  --env-file "$root/deploy/.env" --env-file "$manifest"
  -f "$release/deploy/docker-compose.prod.yml")
# Do not print rendered config: it contains application secrets.
"${compose[@]}" config --quiet

# This pipeline updates an existing stack only; initial provisioning is separate.
test -n "$("${compose[@]}" ps --status running -q db)" || {
  echo 'Existing database must be running before deployment'; exit 1;
}
mkdir -p "$root/backups"
backup="$root/backups/pre-$commit-$(date -u +%Y%m%dT%H%M%SZ).dump"
"${compose[@]}" exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$backup.partial"
test -s "$backup.partial"
mv "$backup.partial" "$backup"
echo "Database backup saved: $backup"

# Force rerun even if the previous migration container exited successfully.
"${compose[@]}" up --no-build --no-deps --force-recreate --abort-on-container-exit --exit-code-from migrate migrate
"${compose[@]}" up -d --no-build --no-deps --wait --wait-timeout 180 web worker

mv "$manifest" "$release/images.env"
if [[ -f "$root/current-release" && "$(cat "$root/current-release")" != "$commit" ]]; then
  cp "$root/current-release" "$root/previous-release"
fi
printf '%s\n' "$commit" > "$root/current-release.tmp"
mv "$root/current-release.tmp" "$root/current-release"
echo "Deployed $commit; web and worker are healthy."
