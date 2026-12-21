#!/bin/bash
# Run by blackfish-runner-heartbeat.timer every two minutes on the machine with the blackfish-linux
# runners (FORK.md, Linux runners, BAD-1978). GITHUB_TOKEN cannot list a repository's runners, so
# fork-sync's `runner` job cannot ask GitHub whether one is online. This tells it instead: the
# repository variable BLACKFISH_LINUX_RUNNER_SEEN holds the time (epoch seconds) a blackfish-linux
# runner was last seen online while this machine had room for a job (disk, memory, and a load of its
# own work under half its CPUs) and the jobs' git was new enough for the fork tests, and 0 otherwise.
# fork-sync sends its Linux jobs to the label only while that time is recent; a machine that is off
# or out of room stops writing, and the jobs go to GitHub's hosted runners.
#
# Usage: heartbeat.sh RUNNER_FOLDER  (any one runner folder, or their parent: its disk is checked)
# gh's token: the systemd credential github-token when the unit passes one (the system heartbeat of
# setup-runner-user.sh: a fine-grained token with Administration read and Variables write on this
# repository, BAD-2002), else gh's own login. Only gh sees it; nothing else here runs with it.
# BLACKFISH_RUNNER_JOB_PATH, when set, is the jobs' PATH (else the folder's .env PATH).
set -u
repo='saltyfireball/orca'
variable='BLACKFISH_LINUX_RUNNER_SEEN'
folder="${1:?usage: heartbeat.sh RUNNER_FOLDER}"
min_free_gb="${BLACKFISH_RUNNER_MIN_FREE_GB:-30}"
min_mem_gb="${BLACKFISH_RUNNER_MIN_MEM_GB:-8}"
# A machine busy with its own work (a render, a model) runs a job slower than a hosted runner.
max_load="${BLACKFISH_RUNNER_MAX_LOAD:-$(($(nproc) / 2))}"

min_git='2.48'
# The git a job finds first on the PATH of the runner's .env.
job_path="${BLACKFISH_RUNNER_JOB_PATH:-$(sed -n 's/^PATH=//p' "$folder/.env" 2>/dev/null)}"
job_git="$(PATH="${job_path:-$PATH}" git --version 2>/dev/null | awk '{print $3}')"

token_file="${CREDENTIALS_DIRECTORY:+$CREDENTIALS_DIRECTORY/github-token}"
gh_run() {
  if [ -n "$token_file" ] && [ -r "$token_file" ]; then
    GH_TOKEN="$(cat "$token_file")" gh "$@"
  else
    gh "$@"
  fi
}

why=''
free_gb="$(df -Pk "$folder" | awk 'NR==2 {print int($4 / 1048576)}')"
mem_gb="$(awk '/^MemAvailable:/ {print int($2 / 1048576)}' /proc/meminfo)"
# The five-minute load, less what the runners' own jobs add.
load="$(awk '{print int($2)}' /proc/loadavg)"
job_load="$(ps -eo stat=,cgroup= 2>/dev/null | awk '$1 ~ /^[RD]/ && /blackfish-runner@/ {n++} END {print n + 0}')"
load=$((load - job_load))
if ! online="$(gh_run api "repos/$repo/actions/runners" \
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
elif [ "$load" -gt "$max_load" ]; then
  why="load ${load} from the machine's own work (over ${max_load})"
elif [ "$(printf '%s\n' "$min_git" "$job_git" | sort -V | head -1)" != "$min_git" ]; then
  why="the jobs' git is ${job_git:-missing} (fork tests need ${min_git} or newer)"
fi

value="$(date +%s)"
if [ -n "$why" ]; then
  value=0
  echo "heartbeat: $why; Linux jobs go to hosted runners"
fi
gh_run variable set "$variable" -R "$repo" --body "$value"
