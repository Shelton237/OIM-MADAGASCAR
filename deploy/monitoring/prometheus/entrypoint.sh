#!/bin/sh
# Start-up of the Prometheus container: renders the configuration with the public URL of the site, then runs
# Prometheus (retention from PROMETHEUS_RETENTION_TIME / PROMETHEUS_RETENTION_SIZE, default 15 days / 2 GB).
set -eu
case "${MDP_PUBLIC_URL:-}" in
  https://*) ;;
  *) echo "prometheus: MDP_PUBLIC_URL must be an https URL" >&2; exit 1 ;;
esac
MDP_PUBLIC_URL="${MDP_PUBLIC_URL%/}"
export MDP_PUBLIC_URL
sh /etc/mdp/render.sh /etc/mdp/prometheus.yml.tmpl /tmp/prometheus.yml MDP_PUBLIC_URL
exec /bin/prometheus \
  --config.file=/tmp/prometheus.yml \
  --storage.tsdb.path=/prometheus \
  --storage.tsdb.retention.time="${PROMETHEUS_RETENTION_TIME:-15d}" \
  --storage.tsdb.retention.size="${PROMETHEUS_RETENTION_SIZE:-2GB}" \
  --web.listen-address=:9090
