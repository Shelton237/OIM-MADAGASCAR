#!/bin/sh
# Renders a configuration template by replacing ${NAME} placeholders with environment values.
# Usage: render.sh <template> <output> NAME...
# Only the listed names are replaced. Each value must be non-empty and use a conservative character set (URLs, host
# names, e-mail lists), so that it can never inject YAML or awk syntax. Any placeholder left unresolved is an error.
# POSIX sh + awk only: runs in the busybox-based Prometheus and Alertmanager images.
set -eu
tmpl="$1"
out="$2"
shift 2
for name in "$@"; do
  case "$name" in *[!A-Z0-9_]*|'') echo "render: invalid variable name '$name'" >&2; exit 1 ;; esac
  eval "value=\${$name-}"
  if [ -z "$value" ]; then echo "render: $name is empty" >&2; exit 1; fi
  case "$value" in *[!A-Za-z0-9@._:/+,=-]*) echo "render: $name contains unexpected characters" >&2; exit 1 ;; esac
done
awk -v names="$*" '
  BEGIN { n = split(names, list, " ") }
  { for (i = 1; i <= n; i++) gsub("\\$\\{" list[i] "\\}", ENVIRON[list[i]]); print }
' "$tmpl" > "$out"
if grep -q '\${' "$out"; then
  echo "render: unresolved placeholder in $out" >&2
  exit 1
fi
