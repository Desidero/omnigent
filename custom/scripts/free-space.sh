#!/usr/bin/env bash
# Stop a build early when the disk it writes to is nearly full.
#
#   custom/scripts/free-space.sh [--for WHAT] <path>...
#
# Fails (exit 1) when the filesystem holding any <path> has less than
# $CUSTOM_MIN_FREE_GB GB free (default 20; 0 turns the check off). A path
# that does not exist yet is checked on its nearest existing parent.
# build-custom.sh, release/build.sh and release/build-image.sh run it before
# they write trees, install sets or images; --for names that step in the
# message. Keep to bash 3.2 and POSIX df: macOS runs it too.
set -euo pipefail

what="this build"
paths=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --for) what="$2"; shift 2 ;;
    -h|--help) awk 'NR == 1 { next } /^#/ { sub(/^# ?/, ""); print; next } { exit }' "${BASH_SOURCE[0]}"; exit 0 ;;
    -*) echo "unknown option: $1" >&2; exit 2 ;;
    *) paths+=("$1"); shift ;;
  esac
done
[[ ${#paths[@]} -gt 0 ]] || { echo "usage: free-space.sh [--for WHAT] <path>..." >&2; exit 2; }

min="${CUSTOM_MIN_FREE_GB:-20}"
[[ "$min" =~ ^[0-9]+$ ]] \
  || { echo "error: CUSTOM_MIN_FREE_GB must be a whole number of GB (0 turns the check off), not '$min'" >&2; exit 2; }
[[ "$min" -gt 0 ]] || exit 0

seen=" "
for path in "${paths[@]}"; do
  probe="$path"
  while [[ ! -e "$probe" ]]; do
    parent="$(dirname "$probe")"
    [[ "$parent" != "$probe" ]] || break
    probe="$parent"
  done
  # POSIX output, 1K blocks: the last line is "device total used available capacity mount".
  line="$(df -Pk "$probe" 2>/dev/null | awk 'END { m = $6; for (i = 7; i <= NF; i++) m = m " " $i; print $4, m }')" || true
  read -r avail_kb mount <<< "$line" || true
  if [[ ! "${avail_kb:-}" =~ ^[0-9]+$ ]]; then
    echo "warning: could not read the free space for $path; not checking it" >&2
    continue
  fi
  [[ "$seen" != *" $mount "* ]] || continue
  seen="$seen$mount "
  avail_gb=$((avail_kb / 1024 / 1024))
  if [[ "$avail_gb" -lt "$min" ]]; then
    echo "error: only $avail_gb GB free on $mount (holding $path); $what needs at least $min GB." >&2
    echo "Free some space, or set CUSTOM_MIN_FREE_GB to a lower number of GB (0 turns this check off)." >&2
    exit 1
  fi
done
