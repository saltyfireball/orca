#!/bin/bash
# Runs before and after every job on a blackfish-linux runner (ACTIONS_RUNNER_HOOK_JOB_STARTED via
# job-started.sh, and ACTIONS_RUNNER_HOOK_JOB_COMPLETED). Leaves nothing from one job for the next:
# processes still running from the job, credentials a job wrote into the runner's home, and the
# runner's TMPDIR. Caches in the runner home (pnpm store, Electron and Node downloads) stay, unless
# the disk is short of room. FORK.md, Linux runners (BAD-1978).
set -u
shopt -s nullglob
root="$(cd "$(dirname "$0")/.." && pwd)"
home="$root/_home"
# The runner's TMPDIR, from its .env: a short path under /tmp (vitest falls back to the shared /tmp
# when TMPDIR plus its run folder is over 50 characters, and other runs on the machine sweep there).
# Only this runner's own: exactly /tmp/blackfish-runner-N for folder actions-runner-blackfish-N, or a
# folder inside the runner folder. Anything else (another runner's, a folder below either, a path
# with ..) is never emptied; the runner's _tmp is used instead.
tmp="$(sed -n 's/^TMPDIR=//p' "$root/.env" 2>/dev/null | tail -1)"
instance="${root##*/actions-runner-blackfish-}"
own_tmp=''
if [ "${root##*/}" = "actions-runner-blackfish-$instance" ] && [[ "$instance" =~ ^[A-Za-z0-9_-]+$ ]]; then
  own_tmp="/tmp/blackfish-runner-$instance"
fi
case "$tmp" in
  */../* | */.. | */./* | */.) tmp="$root/_tmp" ;;
  "$root"/?*) ;;
  *) [ -n "$own_tmp" ] && [ "$tmp" = "$own_tmp" ] || tmp="$root/_tmp" ;;
esac
min_free_gb="${BLACKFISH_RUNNER_MIN_FREE_GB:-30}"

# This hook and the runner that started it (runsvc, listener, worker) are never stopped.
declare -A keep=()
pid=$$
while [ -n "$pid" ] && [ "$pid" != 0 ]; do
  keep[$pid]=1
  pid="$(awk '{print $4}' "/proc/$pid/stat" 2>/dev/null)"
done

# 0 when $1 is this hook or one of its own children (the pipelines below).
is_mine() {
  local p="$1"
  while [ -n "$p" ] && [ "$p" != 0 ] && [ "$p" != 1 ]; do
    [ "$p" = "$$" ] && return 0
    p="$(awk '{print $4}' "/proc/$p/stat" 2>/dev/null)"
  done
  return 1
}

# Processes a job left: everything else in the runner service's own cgroup (only when this is that
# runner's own hook: unit blackfish-runner@N for folder actions-runner-blackfish-N, so a copy a test
# runs inside a job sweeps nothing of the job's), and any process of this user whose command line or working
# folder is inside the runner's work, temp or home folders (orcad daemons, test servers, watchers).
leftovers() {
  local cg procs="" p cmd cwd
  cg="$(sed -n 's/^0:://p' /proc/self/cgroup 2>/dev/null)"
  case "${cg##*/}" in
    "blackfish-runner@${root##*/actions-runner-blackfish-}.service")
      [ "${root##*/}" = "actions-runner-blackfish-${root##*/actions-runner-blackfish-}" ] &&
        procs="$(cat "/sys/fs/cgroup$cg/cgroup.procs" 2>/dev/null)"
      ;;
  esac
  for p in $procs; do
    [ -n "${keep[$p]:-}" ] || is_mine "$p" || echo "$p"
  done
  for p in $(pgrep -u "$(id -u)" 2>/dev/null); do
    [ -n "${keep[$p]:-}" ] && continue
    # A process can exit between pgrep and here; its /proc entry is then gone, and that is fine.
    cmd="$(tr '\0' ' ' 2>/dev/null <"/proc/$p/cmdline")"
    cwd="$(readlink "/proc/$p/cwd" 2>/dev/null)"
    case "$cmd $cwd/" in
      *"$root/_work/"* | *"$tmp/"* | *"$home/"*) is_mine "$p" || echo "$p" ;;
    esac
  done
}

stop_leftovers() {
  local signal="$1" p
  for p in $(leftovers | sort -u); do
    kill "-$signal" "$p" 2>/dev/null || true
  done
}
stop_leftovers TERM
if [ -n "$(leftovers)" ]; then
  sleep 3
  stop_leftovers KILL
fi

# Credentials a job may have written into the runner home.
rm -rf "$home/.ssh" "$home/.config/gh" "$home/.npmrc" "$home/.gitconfig" "$home/.git-credentials" \
  "$home/.docker" "$home/.netrc" "$home/.gnupg"

# The runner empties _work/_temp itself; this is the runner's TMPDIR, one job's at a time.
rm -rf "$tmp"
mkdir -p "$tmp" "$home"
chmod 700 "$tmp" "$home"

# Every job starts from an empty workspace, as on a hosted runner: a checkout a job reused would
# keep its remotes, local git config, fetched tags and build output. The workspace folders
# (_work/REPO/REPO) stay; the runner's own _actions, _temp and _tool folders are not workspaces.
for dir in "$root"/_work/*/*/; do
  case "$dir" in "$root"/_work/_*) continue ;; esac
  find "$dir" -mindepth 1 -maxdepth 1 -exec rm -rf {} + 2>/dev/null
done

# A full disk once stopped the machine's other work: when the runner's disk is short of room, the
# caches go too (they come back on the next install).
free_gb="$(df -Pk "$root" | awk 'NR==2 {print int($4 / 1048576)}')"
if [ "${free_gb:-0}" -lt "$min_free_gb" ]; then
  echo "Runner disk has ${free_gb}G free (under ${min_free_gb}G): removing the runner's caches"
  rm -rf "$home/.cache" "$home/.local/share/pnpm" "$home/.npm" "$home/.electron" "$root/_work/_tool"
fi
exit 0
