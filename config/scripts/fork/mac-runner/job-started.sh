#!/bin/bash
# ACTIONS_RUNNER_HOOK_JOB_STARTED of the blackfish-release Mac runners (FORK.md, Release runner,
# BAD-1901): the runner takes only the release workflow, dispatched from main. A job from any other
# workflow, event or ref (a pull request carrying its own workflow file, say) fails here, before its
# first step runs. GitHub does not let a workflow override GITHUB_* values.
set -u
repo='saltyfireball/orca'
want_workflow="$repo/.github/workflows/fork-sync.yml@refs/heads/main"
if [ "${GITHUB_REPOSITORY:-}" != "$repo" ] ||
  [ "${GITHUB_EVENT_NAME:-}" != "workflow_dispatch" ] ||
  [ "${GITHUB_REF:-}" != "refs/heads/main" ] ||
  [ "${GITHUB_WORKFLOW_REF:-}" != "$want_workflow" ]; then
  echo "::error::This runner only runs $want_workflow on workflow_dispatch (got ${GITHUB_EVENT_NAME:-?} ${GITHUB_WORKFLOW_REF:-?} ${GITHUB_REF:-?})"
  exit 1
fi

# A runner runs jobs only as its own user (mac-runner/setup-runner-user.sh, BAD-2018), and then
# only when it really is isolated: not root, in no admin group (staff reads every home macOS
# makes), with a umask that leaves files readable by all, and every other home
# (BLACKFISH_RUNNER_PROTECTED_DIRS, default each /Users folder but Shared, and /var/root)
# unreadable to it. A runner left as the owner's LaunchAgent (the setup fell back, or after
# --rollback) refuses every job unless its .env sets BLACKFISH_RUNNER_OWNER_RUN=1, which --rollback
# writes and each job's log then warns about (BAD-2054). BLACKFISH_RUNNER_USER names the runner's
# user for the tests only.
runner_user="${BLACKFISH_RUNNER_USER:-_blackfishrunner}"
me="$(id -un)"
echo "Runner user: $me ($(id -u)), umask $(umask)"
if [ "$me" != "$runner_user" ]; then
  if [ "${BLACKFISH_RUNNER_OWNER_RUN:-}" != 1 ]; then
    echo "::error::This runner runs as $me, not as its own user $runner_user, so a job could read $me's files. Move it with setup-runner-user.sh, or set BLACKFISH_RUNNER_OWNER_RUN=1 in the runner's .env to run jobs as $me anyway"
    exit 1
  fi
  echo "::warning::This runner runs as $me, not as its own user $runner_user: BLACKFISH_RUNNER_OWNER_RUN=1 in its .env lets this job reach $me's files. Move it back with setup-runner-user.sh"
  exec "$(dirname "$0")/job-cleanup.sh"
fi
why=''
protected="${BLACKFISH_RUNNER_PROTECTED_DIRS:-}"
if [ -z "$protected" ]; then
  for dir in /Users/*; do
    [ "$dir" = /Users/Shared ] || protected="$protected $dir"
  done
  protected="$protected /var/root"
fi
if [ "$(id -u)" = 0 ]; then
  why='it runs as root'
elif id -Gn | tr ' ' '\n' | grep -qxF "$(printf '%s\n' ${BLACKFISH_RUNNER_ADMIN_GROUPS:-admin wheel staff})"; then
  why="its user is in an admin group ($(id -Gn))"
elif [ $((8#$(umask) & 8#044)) != 0 ]; then
  why="its umask $(umask) would ship an app only its user can read"
else
  for dir in $protected; do
    if [ -n "$(find "$dir" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]; then
      why="it can read $dir"
      break
    fi
  done
fi
if [ -n "$why" ]; then
  echo "::error::This runner must not reach other users' files, but $why"
  exit 1
fi
exec "$(dirname "$0")/job-cleanup.sh"
