#!/bin/bash
# ACTIONS_RUNNER_HOOK_JOB_STARTED of the blackfish-linux runners (FORK.md, Linux runners, BAD-1978).
# The runner takes only the fork's own workflows run from main: dispatched, scheduled or pushed on
# refs/heads/main. A job from any other workflow, event, ref or repository (a pull request carrying
# its own workflow file, say) fails here, before its first step. GitHub does not let a workflow
# override GITHUB_* values. A reusable workflow called by an allowed one carries its caller's
# GITHUB_WORKFLOW_REF, so its jobs pass too.
set -u
repo='saltyfireball/orca'
allowed_workflows='fork-sync.yml'

workflow_ref="${GITHUB_WORKFLOW_REF:-}"
allowed=false
for name in $allowed_workflows; do
  if [ "$workflow_ref" = "$repo/.github/workflows/$name@refs/heads/main" ]; then
    allowed=true
  fi
done
case "${GITHUB_EVENT_NAME:-}" in
  workflow_dispatch | schedule | push) ;;
  *) allowed=false ;;
esac
if [ "${GITHUB_REPOSITORY:-}" != "$repo" ] || [ "${GITHUB_REF:-}" != 'refs/heads/main' ]; then
  allowed=false
fi
if [ "$allowed" != true ]; then
  echo "::error::This runner only runs $repo's own workflows ($allowed_workflows) from main (got ${GITHUB_EVENT_NAME:-?} ${GITHUB_WORKFLOW_REF:-?} ${GITHUB_REF:-?})"
  exit 1
fi
exec "$(dirname "$0")/job-cleanup.sh"
