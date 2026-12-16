#!/usr/bin/env bash
# Pulls the container images the Linux server smoke test runs in (BAD-1901, FORK.md "Upstream
# hook: orca-server-artifact.yml"). Hosted runners log Docker in to Docker Hub with credentials of
# their own, and when Docker Hub refuses those ("incorrect username or password", "too many failed
# login attempts") every pull failed while the step, whose pulls ran in the background, still passed.
# Each image is tried, in order, until one pull works:
#   1. Docker Hub with the runner's own Docker config, PULL_ATTEMPTS times with a growing pause
#   2. Docker Hub anonymously (an empty DOCKER_CONFIG), once
#   3. each mirror of Docker's official images in PULL_MIRRORS, anonymously, tagged as the image
# An image no source gives fails the step with an ::error naming it, so the smoke test never
# starts without it. Usage: pull-smoke-images.sh IMAGE...
#
# pull-smoke-images.sh --print IMAGE pulls one image the same way and prints the reference to run
# on stdout (everything else goes to stderr): IMAGE itself, or the mirror's reference to the same
# digest when only a mirror gave it. A digest-pinned image keeps its pin, since a mirror copy
# cannot be tagged under the Docker Hub name with that digest. Used as
#   docker run ... "$(bash config/scripts/fork/pull-smoke-images.sh --print node:TAG@sha256:...)"
# where an empty reference (no source gave it) fails the docker run.
set -uo pipefail

print=false
if [ "${1:-}" = --print ]; then
  print=true
  shift
  if [ "$#" -ne 1 ]; then
    echo "usage: pull-smoke-images.sh --print IMAGE" >&2
    exit 2
  fi
  exec 3>&1 1>&2
fi

attempts="${PULL_ATTEMPTS:-3}"
pause="${PULL_PAUSE_SECONDS:-5}"
mirrors="${PULL_MIRRORS:-mirror.gcr.io/library public.ecr.aws/docker/library}"
anonymous="$(mktemp -d)"
trap 'rm -rf "$anonymous"' EXIT

# found REF: in --print mode, REF is the reference the caller runs.
found() {
  if $print; then
    printf '%s\n' "$1" >&3
  fi
}

pull_one() {
  local image="$1" try wait="$pause" mirror
  for ((try = 1; try <= attempts; try++)); do
    if docker pull -q "$image" >/dev/null; then
      echo "pulled $image"
      found "$image"
      return 0
    fi
    if [ "$try" -lt "$attempts" ]; then
      echo "::warning::docker pull $image failed (try $try of $attempts); again in ${wait}s"
      sleep "$wait"
      wait=$((wait * 3))
    fi
  done
  if DOCKER_CONFIG="$anonymous" docker pull -q "$image" >/dev/null; then
    echo "::warning::pulled $image only without the runner's Docker Hub login"
    found "$image"
    return 0
  fi
  for mirror in $mirrors; do
    DOCKER_CONFIG="$anonymous" docker pull -q "$mirror/$image" >/dev/null || continue
    if $print; then
      echo "::warning::pulled $image from $mirror (Docker Hub refused it); running $mirror/$image"
      found "$mirror/$image"
      return 0
    fi
    if docker tag "$mirror/$image" "$image"; then
      echo "::warning::pulled $image from $mirror (Docker Hub refused it)"
      return 0
    fi
  done
  echo "::error::Could not pull $image from Docker Hub or any mirror ($mirrors)"
  return 1
}

if $print; then
  pull_one "$1"
  exit $?
fi

if [ "$#" -eq 0 ]; then
  echo "usage: pull-smoke-images.sh IMAGE..." >&2
  exit 2
fi

pids=()
for image in "$@"; do
  pull_one "$image" &
  pids+=("$!")
done
failed=0
for pid in "${pids[@]}"; do
  wait "$pid" || failed=1
done
exit "$failed"
