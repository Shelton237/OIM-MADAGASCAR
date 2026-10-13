#!/usr/bin/env bash
# Receive the job-scoped registry token on stdin; never persist it after deployment.
set -euo pipefail
umask 077
root="${1:?Deployment root required}"
commit="${2:?Commit required}"
prefix="${3:?Registry prefix required}"
user="${4:?Registry user required}"
[[ "$root" =~ ^/[a-zA-Z0-9/_-]+$ && "$root" != / ]]
[[ "$commit" =~ ^[0-9a-f]{40}$ ]]
[[ "$prefix" =~ ^ghcr\.io/[a-z0-9._/-]+$ ]]
[[ "$user" =~ ^[a-zA-Z0-9_-]+$ ]]
release="$root/releases/$commit"
test -f "$release/deploy/scripts/deploy.sh"
IFS= read -r registry_token
test -n "$registry_token"
DOCKER_CONFIG=$(mktemp -d "$release/.registry.XXXXXX")
export DOCKER_CONFIG
cleanup() {
  rm -f -- "$DOCKER_CONFIG/config.json"
  rmdir -- "$DOCKER_CONFIG"
}
trap cleanup EXIT
printf '%s' "$registry_token" | docker login ghcr.io --username "$user" --password-stdin
unset registry_token
bash "$release/deploy/scripts/deploy.sh" "$root" "$commit" "$prefix"
