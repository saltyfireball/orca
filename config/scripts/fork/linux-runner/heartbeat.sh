#!/bin/bash
# Run by blackfish-runner-heartbeat.timer every two minutes on the machine with the blackfish-linux
# runners (FORK.md, Linux runners, BAD-1978). GITHUB_TOKEN cannot list a repository's runners, so
# fork-sync's `runner` job cannot ask GitHub whether one is online. This tells it instead: the
# repository variable BLACKFISH_LINUX_RUNNER_SEEN holds the time (epoch seconds) a blackfish-linux
# runner was last seen online while this machine had room for a job, and 0 when it had none.
# fork-sync sends its Linux jobs to the label only while that time is recent; a machine that is off
# or out of room stops writing, and the jobs go to GitHub's hosted runners.
#
# Usage: heartbeat.sh RUNNER_FOLDER  (any one runner folder: its disk is the one checked)
# Needs gh logged in as an account that may administer the repository (runners and variables).
set -u
repo='saltyfireball/orca'
variable='BLACKFISH_LINUX_RUNNER_SEEN'
folder="${1:?usage: heartbeat.sh RUNNER_FOLDER}"
min_free_gb="${BLACKFISH_RUNNER_MIN_FREE_GB:-30}"
min_mem_gb="${BLACKFISH_RUNNER_MIN_MEM_GB:-8}"

why=''
free_gb="$(df -Pk "$folder" | awk 'NR==2 {print int($4 / 1048576)}')"
mem_gb="$(awk '/^MemAvailable:/ {print int($2 / 1048576)}' /proc/meminfo)"
if ! online="$(gh api "repos/$repo/actions/runners" \
  --jq '[.runners[] | select(.status == "online") | select(any(.labels[]; .name == "blackfish-linux"))] | length')"; then
  # GitHub did not answer: write nothing, so the last time stands until it goes stale.
  echo 'heartbeat: could not list the runners; nothing written' >&2
  exit 1
fi
if [ "${online:-0}" -lt 1 ]; then
  why="no blackfish-linux runner online"
elif [ "${free_gb:-0}" -lt "$min_free_gb" ]; then
  why="${free_gb}G free on the runner disk (under ${min_free_gb}G)"
elif [ "${mem_gb:-0}" -lt "$min_mem_gb" ]; then
  why="${mem_gb}G memory available (under ${min_mem_gb}G)"
fi

value="$(date +%s)"
if [ -n "$why" ]; then
  value=0
  echo "heartbeat: $why; Linux jobs go to hosted runners"
fi
gh variable set "$variable" -R "$repo" --body "$value"
