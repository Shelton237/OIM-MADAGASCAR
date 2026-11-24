#!/bin/sh
# Start-up of the Alertmanager container: generates /tmp/alertmanager.yml from environment variables, then runs
# Alertmanager. Routing by severity (docs/runbooks/alertes.md):
#   critical -> ALERT_EMAIL_CRITICAL, immediately, repeated every hour while firing;
#   major    -> ALERT_EMAIL_MAJOR (default: the critical list), grouped 2 min, repeated every 4 hours;
#   minor    -> ALERT_EMAIL_MINOR (default: the major list), grouped 10 min, repeated once a day;
#   none     -> nowhere (Watchdog, proves the alert chain is evaluated).
# The SMTP password is written to a private tmpfs file and referenced with smtp_auth_password_file: it never appears
# in the generated configuration. Without ALERT_SMTP_SMARTHOST every alert goes to a "null" receiver (warning printed).
#
# Usage outside the container (CI check): ALERTMANAGER_CONFIG_ONLY=1 OUT_DIR=<dir> sh entrypoint.sh
set -eu
render_dir="${OUT_DIR:-/tmp}"
config="$render_dir/alertmanager.yml"
password_file="$render_dir/smtp_password"

safe() {
  # Conservative character set: host:port, e-mail addresses and comma separated lists only.
  case "$2" in *[!A-Za-z0-9@._:+,=-]*) echo "alertmanager: $1 contains unexpected characters" >&2; exit 1 ;; esac
}

# ALERT_SMTP_* take precedence over the platform's SMTP_* settings (deploy/.env).
smarthost="${ALERT_SMTP_SMARTHOST:-}"
if [ -z "$smarthost" ] && [ -n "${SMTP_HOST:-}" ]; then smarthost="$SMTP_HOST:${SMTP_PORT:-587}"; fi
user="${ALERT_SMTP_USER:-${SMTP_USER:-}}"
from="${ALERT_SMTP_FROM:-${SMTP_FROM:-$user}}"
password="${ALERT_SMTP_PASSWORD:-${SMTP_PASSWORD:-}}"
require_tls="${ALERT_SMTP_REQUIRE_TLS:-true}"
critical="${ALERT_EMAIL_CRITICAL:-}"
major="${ALERT_EMAIL_MAJOR:-$critical}"
minor="${ALERT_EMAIL_MINOR:-$major}"
external_url="${ALERTMANAGER_EXTERNAL_URL:-http://127.0.0.1:9093}"

case "$require_tls" in true|false) ;; *) echo "alertmanager: ALERT_SMTP_REQUIRE_TLS must be true or false" >&2; exit 1 ;; esac
case "$external_url" in http://*|https://*) ;; *) echo "alertmanager: ALERTMANAGER_EXTERNAL_URL must be an http(s) URL" >&2; exit 1 ;; esac
safe ALERTMANAGER_EXTERNAL_URL "$(printf '%s' "$external_url" | sed 's#^https\{0,1\}://##; s#/#.#g')"

umask 077
email=1
if [ -z "$smarthost" ]; then
  email=0
  echo "alertmanager: WARNING ALERT_SMTP_SMARTHOST (or SMTP_HOST) is empty: no alert e-mail will be sent." >&2
else
  safe ALERT_SMTP_SMARTHOST "$smarthost"
  case "$smarthost" in *:[0-9]*) ;; *) echo "alertmanager: ALERT_SMTP_SMARTHOST must be host:port" >&2; exit 1 ;; esac
  [ -n "$from" ] || { echo "alertmanager: ALERT_SMTP_FROM (or SMTP_FROM) is required with SMTP" >&2; exit 1; }
  [ -n "$critical" ] || { echo "alertmanager: ALERT_EMAIL_CRITICAL is required with SMTP" >&2; exit 1; }
  for pair in "ALERT_SMTP_FROM=$from" "ALERT_SMTP_USER=$user" "ALERT_EMAIL_CRITICAL=$critical" \
    "ALERT_EMAIL_MAJOR=$major" "ALERT_EMAIL_MINOR=$minor"; do
    safe "${pair%%=*}" "${pair#*=}"
  done
fi

{
  echo "# Generated at container start by deploy/monitoring/alertmanager/entrypoint.sh. Do not edit."
  echo "global:"
  echo "  resolve_timeout: 5m"
  if [ "$email" = 1 ]; then
    echo "  smtp_smarthost: '$smarthost'"
    echo "  smtp_from: '$from'"
    echo "  smtp_require_tls: $require_tls"
    if [ -n "$user" ]; then
      echo "  smtp_auth_username: '$user'"
      printf '%s' "$password" > "$password_file"
      echo "  smtp_auth_password_file: '$password_file'"
    fi
  fi
  cat <<'YAML'
route:
  receiver: minor
  group_by: [alertname, severity]
  group_wait: 2m
  group_interval: 5m
  repeat_interval: 24h
  routes:
    - matchers: ['severity="none"']
      receiver: "null"
    - matchers: ['severity="critical"']
      receiver: critical
      group_wait: 30s
      group_interval: 5m
      repeat_interval: 1h
    - matchers: ['severity="major"']
      receiver: major
      group_wait: 2m
      repeat_interval: 4h
    - matchers: ['severity="minor"']
      receiver: minor
      group_wait: 10m
      repeat_interval: 24h

# A critical alert silences the lower levels of the same family (e.g. disk > 90 % hides disk > 80 %).
inhibit_rules:
  - source_matchers: ['severity="critical"']
    target_matchers: ['severity=~"major|minor"']
    equal: [family]
  - source_matchers: ['severity="major"']
    target_matchers: ['severity="minor"']
    equal: [family]

receivers:
  - name: "null"
YAML
  for level in critical major minor; do
    echo "  - name: $level"
    if [ "$email" = 1 ]; then
      case "$level" in critical) to="$critical" ;; major) to="$major" ;; minor) to="$minor" ;; esac
      echo "    email_configs:"
      echo "      - to: '$to'"
      echo "        send_resolved: true"
      echo "        headers:"
      echo "          Subject: '[MDP $level] {{ .Status | toUpper }} {{ .CommonLabels.alertname }} ({{ .Alerts | len }})'"
    fi
  done
} > "$config"

[ "${ALERTMANAGER_CONFIG_ONLY:-0}" = 1 ] && exit 0
exec /bin/alertmanager \
  --config.file="$config" \
  --storage.path=/alertmanager \
  --web.listen-address=:9093 \
  --web.external-url="$external_url" \
  --cluster.listen-address=
