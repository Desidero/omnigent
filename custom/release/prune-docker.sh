#!/usr/bin/env bash
# Free the disk that local image builds use: Docker build cache unused for a
# while, and local release images older than the previous release.
#
#   custom/release/prune-docker.sh [--image NAME] [--keep N] [--cache-hours H] [--dry-run]
#
# --image NAME      the image repository whose release tags to prune (default
#                   $IMAGE_NAME, else ghcr.io/desidero/omnigent-server)
# --keep N          release images to keep per kind (default 2: the newest
#                   release and the one before it); the whole series and each
#                   build set count separately
# --cache-hours H   remove build cache unused for longer than H hours
#                   (default 72)
# --dry-run         print what it would remove and remove nothing
#
# Release images are the tags custom-<date>.<n> and custom-<date>.<n>-<set>,
# newest by date and number. Other tags (local build-* builds) and other
# images stay. An image a container still uses stays too: docker refuses to
# remove it, and this script only warns. Nothing runs this by default:
# build-image.sh --prune and publish.sh with PRUNE_DOCKER=true call it, and CI
# sets neither.
set -euo pipefail

image="${IMAGE_NAME:-ghcr.io/desidero/omnigent-server}"
keep=2 cache_hours=72 dry_run=0
usage() { awk 'NR == 1 { next } /^#/ { sub(/^# ?/, ""); print; next } { exit }' "${BASH_SOURCE[0]}"; exit "${1:-0}"; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --image) image="$2"; shift 2 ;;
    --keep) keep="$2"; shift 2 ;;
    --cache-hours) cache_hours="$2"; shift 2 ;;
    --dry-run) dry_run=1; shift ;;
    -h|--help) usage 0 ;;
    *) echo "unknown argument: $1" >&2; usage 2 ;;
  esac
done
[[ "$keep" =~ ^[0-9]+$ && "$cache_hours" =~ ^[0-9]+$ ]] \
  || { echo "error: --keep and --cache-hours take whole numbers" >&2; exit 2; }
[[ "${image##*:}" == */* ]] || image="${image%:*}"  # drop a tag, not a registry port

run() {
  if [[ "$dry_run" == 1 ]]; then
    echo "would run: $*"
  else
    "$@"
  fi
}

# 1. Build cache that no build used for cache_hours.
run docker builder prune --force --filter "until=${cache_hours}h"

# 2. Release tags as "kind date number tag" (kind "-" is the whole series),
#    newest first within each kind; everything after the first $keep goes.
mapfile -t stale < <(
  docker image ls "$image" --format '{{.Tag}}' \
    | sed -nE 's/^(custom-([0-9]{4}-[0-9]{2}-[0-9]{2})\.([0-9]+)(-(.+))?)$/\5 \2 \3 \1/p' \
    | awk '{ if (NF == 3) print "-", $0; else print }' \
    | sort -k1,1 -k2,2r -k3,3nr \
    | awk -v keep="$keep" '{ if (++count[$1] > keep) print $4 }'
)
if [[ ${#stale[@]} -eq 0 ]]; then
  echo "no release images of $image older than the newest $keep per kind"
fi
for tag in "${stale[@]}"; do
  run docker image rm "$image:$tag" || echo "warning: kept $image:$tag (docker would not remove it)" >&2
done
