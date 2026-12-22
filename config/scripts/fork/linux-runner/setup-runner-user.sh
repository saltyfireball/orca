#!/bin/bash
# Moves the blackfish-linux runners from the owner's systemd user services (BAD-1978) to a system
# user of their own, so a job (freshly merged upstream code) cannot read the owner's home, SSH keys
# or gh login (FORK.md, Linux runners, BAD-2002). Run as root, from the owner's checkout:
#
#   sudo bash setup-runner-user.sh [--owner USER] [--token-stdin] [--dry-run] [--rollback]
#
# It creates the user blackfish-runner (no login shell, no password, no admin group, home
# /var/lib/blackfish-runner), builds git, zip and unzip into /opt/blackfish-runner/tools from
# tools.conda-lock.txt (unprivileged, as that user), copies each runner folder
# ~OWNER/actions-runner-blackfish-N once (its registration, not its work, home, temp or logs: the
# runner keeps its name and needs no new registration token), writes its .env, .path and hooks,
# and installs the system units from system/. Then, one runner at a time and only while it has no
# job, it stops and disables the owner's user service and starts the system one; when that does not
# say "Listening for Jobs" within three minutes it is stopped and the owner's service started again,
# with hooks that refuse its jobs. The owner's services and runner folders stay in place, stopped:
# --rollback starts them again and sets BLACKFISH_RUNNER_OWNER_RUN=1 in their .env, so their jobs
# run as the owner, each with a warning (BAD-2054).
#
# The heartbeat moves only with its own token: --token-stdin reads a fine-grained token
# (repository saltyfireball/orca only; Administration read, Variables read and write) from stdin
# into /etc/blackfish-runner/heartbeat-token (root, 0600), which systemd hands to a heartbeat with a
# user of its own. Without one, the owner's heartbeat timer keeps running with the owner's gh login,
# which no job can reach. Running it again is safe: what is in place already is kept.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
user='blackfish-runner'
# Overridable for the dry-run tests only; the system units name these paths.
base="${BLACKFISH_SETUP_BASE:-/var/lib/blackfish-runner}"
opt="${BLACKFISH_SETUP_OPT:-/opt/blackfish-runner}"
etc="${BLACKFISH_SETUP_ETC:-/etc/blackfish-runner}"
unit_dir="${BLACKFISH_SETUP_UNIT_DIR:-/etc/systemd/system}"
idle_timeout="${BLACKFISH_SETUP_IDLE_TIMEOUT:-3600}"
online_timeout="${BLACKFISH_SETUP_ONLINE_TIMEOUT:-180}"
micromamba_url='https://github.com/mamba-org/micromamba-releases/releases/download/2.10.0-0/micromamba-linux-64'
micromamba_sha256='443d1d661dae658b6759b11202ab3f914678e4a0fff571d27c0d574182d1b520'
system_path='/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
admin_groups='sudo admin wheel docker lxd adm'
min_git='2.48'

dry_run=false
rollback=false
token_stdin=false
owner="${SUDO_USER:-}"
owner_home=''

say() { printf 'setup-runner-user: %s\n' "$*"; }
die() {
  say "$*" >&2
  exit 1
}

usage() {
  sed -n '2,23p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

# A change to the machine; printed instead under --dry-run.
run() {
  if $dry_run; then
    printf '+ %s\n' "$*"
  else
    "$@"
  fi
}

# A command as the runner user (or the owner), from /: runuser keeps root's working folder (often the owner's home
# or checkout, which that user cannot enter, and micromamba then fails once per package).
as_who() {
  local who="$1"
  shift
  (cd / && runuser -u "$who" -- "$@")
}
as_user() { as_who "$user" "$@"; }
# The owner's own runner folder is theirs, so root writes nothing there either (BAD-2054).
as_owner() { as_who "$owner" "$@"; }

owner_systemctl() {
  run systemctl --user -M "$owner@" "$@"
}

# Writes stdin to PATH as the runner user, so root never writes into a folder that user owns.
write_as_user() {
  local mode="$1" path="$2"
  if $dry_run; then
    printf '+ as %s: write %s (%s)\n' "$user" "$path" "$mode"
    sed 's/^/    /'
    return
  fi
  as_user sh -c 'umask 077 && cat >"$1.new" && chmod "$2" "$1.new" && mv -f "$1.new" "$1"' \
    sh "$path" "$mode"
}

# Writes stdin to PATH as the owner.
write_as_owner() {
  local mode="$1" path="$2"
  if $dry_run; then
    printf '+ as %s: write %s (%s)\n' "$owner" "$path" "$mode"
    sed 's/^/    /'
    return
  fi
  as_owner sh -c 'umask 077 && cat >"$1.new" && chmod "$2" "$1.new" && mv -f "$1.new" "$1"' \
    sh "$path" "$mode"
}

# The owner's runner .env with this repository's hooks and, when OWNER_RUN is 1, the override.
owner_env() {
  local old="$1" owner_run="$2"
  if [ -f "$old/.env" ]; then
    grep -vE '^(ACTIONS_RUNNER_HOOK_JOB_STARTED|ACTIONS_RUNNER_HOOK_JOB_COMPLETED|BLACKFISH_RUNNER_ISOLATED|BLACKFISH_RUNNER_OWNER_RUN)=' \
      "$old/.env" || true
  fi
  printf 'ACTIONS_RUNNER_HOOK_JOB_STARTED=%s\n' "$old/hooks/job-started.sh"
  printf 'ACTIONS_RUNNER_HOOK_JOB_COMPLETED=%s\n' "$old/hooks/job-cleanup.sh"
  if [ "$owner_run" = 1 ]; then
    echo 'BLACKFISH_RUNNER_OWNER_RUN=1'
  fi
}

# BAD-2054: before the owner's service starts again it gets this repository's hooks, which refuse a
# job run as anyone but $user unless its .env sets BLACKFISH_RUNNER_OWNER_RUN=1. --rollback sets it
# (each job's log then warns that it runs as the owner); a failed switch does not, so that runner
# takes no job until it is moved or rolled back.
arm_owner_runner() {
  local n="$1" owner_run="$2" old="$owner_home/actions-runner-blackfish-$1" hook
  if [ ! -f "$old/.runner" ]; then
    say "blackfish-linux-$n: no owner runner folder to arm"
    return
  fi
  if $dry_run; then
    printf '+ as %s: mkdir %s/hooks\n' "$owner" "$old"
  else
    as_owner mkdir -p "$old/hooks"
  fi
  for hook in job-started.sh job-cleanup.sh; do
    write_as_owner 0700 "$old/hooks/$hook" <"$here/$hook"
  done
  owner_env "$old" "$owner_run" | write_as_owner 0600 "$old/.env"
}

# The runner numbers: owner folders ~/actions-runner-blackfish-N with a registration, and any
# already moved.
instances() {
  local dir n
  for dir in "$owner_home"/actions-runner-blackfish-* "$base"/actions-runner-blackfish-*; do
    n="${dir##*/actions-runner-blackfish-}"
    [[ "$n" =~ ^[0-9]+$ ]] && [ -f "$dir/.runner" ] && echo "$n"
  done | sort -nu
}

render_env() {
  local n="$1" folder="$base/actions-runner-blackfish-$1"
  cat <<EOF
LANG=C.UTF-8
PATH=$opt/tools/bin:$system_path
HOME=$folder/_home
TMPDIR=/tmp/blackfish-runner-$n
CUDA_VISIBLE_DEVICES=
NVIDIA_VISIBLE_DEVICES=void
ACTIONS_RUNNER_HOOK_JOB_STARTED=$folder/hooks/job-started.sh
ACTIONS_RUNNER_HOOK_JOB_COMPLETED=$folder/hooks/job-cleanup.sh
BLACKFISH_RUNNER_ISOLATED=1
EOF
}

version_ok() {
  [ -n "$1" ] && [ "$(printf '%s\n' "$min_git" "$1" | sort -V | head -1)" = "$min_git" ]
}

check_machine() {
  [ "$(uname -s)" = Linux ] || die 'Linux only'
  command -v systemctl >/dev/null || die 'needs systemd'
  if ! $dry_run; then
    [ "$(id -u)" = 0 ] || die 'run it as root (sudo bash setup-runner-user.sh), or with --dry-run'
    local tool
    for tool in rsync runuser useradd curl sha256sum; do
      command -v "$tool" >/dev/null || die "needs $tool"
    done
    if $token_stdin || [ -s "$etc/heartbeat-token" ]; then
      command -v gh >/dev/null || die 'the heartbeat needs gh in the system PATH'
    fi
  fi
  [ -n "$owner" ] && [ "$owner" != root ] ||
    die 'no owner: run it through sudo from the owner'\''s login, or pass --owner USER'
  owner_home="${BLACKFISH_SETUP_OWNER_HOME:-$(getent passwd "$owner" | cut -d: -f6)}"
  [ -d "$owner_home" ] || die "no home folder for $owner"
  [ -n "$(instances)" ] || die "no runner folder with a registration in $owner_home or $base"
}

ensure_user() {
  if getent passwd "$user" >/dev/null; then
    local group
    for group in $(id -nG "$user"); do
      case " $admin_groups " in
        *" $group "*) die "$user is in the admin group $group: take it out, then run this again" ;;
      esac
    done
    say "user $user exists"
  else
    run useradd --system --user-group --home-dir "$base" --no-create-home \
      --shell /usr/sbin/nologin "$user"
  fi
  run install -d -o root -g "$user" -m 0750 "$base"
  run install -d -o root -g root -m 0755 "$opt" "$opt/tools"
  run install -d -o root -g root -m 0700 "$etc"
}

# git (2.48 or newer, for the fork tests), zip and unzip at their final prefix, built by the runner
# user from pinned packages and then made root's, so neither a job nor the heartbeat runs a tool a
# job could change.
ensure_tools() {
  local git_version
  git_version="$("$opt/tools/bin/git" --version 2>/dev/null | awk '{print $3}')" || true
  if version_ok "$git_version" && [ -x "$opt/tools/bin/zip" ] && [ -x "$opt/tools/bin/unzip" ]; then
    say "tools in place (git $git_version)"
    return
  fi
  local n
  for n in $(instances); do
    if systemctl is-active --quiet "blackfish-runner@$n.service"; then
      die "the tools in $opt/tools are missing but runners already run as $user: stop them first"
    fi
  done
  if $dry_run; then
    printf '+ build %s/tools/env from tools.conda-lock.txt as %s (micromamba %s)\n' "$opt" "$user" \
      "${micromamba_url##*/download/}"
    return
  fi
  local work
  # What a stopped earlier run left: a part-built env and its download folder.
  rm -rf "$opt/tools/env" "$opt/tools/bin" /tmp/blackfish-runner-tools.*
  install -d -o "$user" -g "$user" -m 0755 "$opt/tools/env"
  work="$(as_user mktemp -d /tmp/blackfish-runner-tools.XXXXXX)"
  if ! as_user env -i PATH="$system_path" HOME="$work" bash -euc '
    work="$1"
    cd "$work"
    curl -fsSL --retry 3 -o "$work/micromamba" "$2"
    printf "%s  %s\n" "$3" "$work/micromamba" | sha256sum -c --quiet
    chmod 700 "$work/micromamba"
    MAMBA_ROOT_PREFIX="$work/root" "$work/micromamba" create -y -q -p "$4" --file /dev/stdin
  ' bash "$work" "$micromamba_url" "$micromamba_sha256" "$opt/tools/env" <"$here/tools.conda-lock.txt"; then
    rm -rf "$work" "$opt/tools/env"
    die "building the tools as $user failed (above); no runner was moved, so run this again once that is fixed"
  fi
  rm -rf "$work"
  chown -R root:root "$opt/tools/env"
  install -d -o root -g root -m 0755 "$opt/tools/bin"
  local tool
  for tool in git zip unzip; do
    ln -sfn "../env/bin/$tool" "$opt/tools/bin/$tool"
  done
  git_version="$("$opt/tools/bin/git" --version | awk '{print $3}')"
  version_ok "$git_version" || die "built git is $git_version, under $min_git"
  say "tools built (git $git_version)"
}

# The first time only: the runner program and its registration, nothing a job left. Copied into a
# root-owned staging folder, handed to the user, then renamed into place.
copy_runner() {
  local n="$1" old="$owner_home/actions-runner-blackfish-$1" new="$base/actions-runner-blackfish-$1"
  local staging="$base/.staging-$1"
  if [ -e "$new" ]; then
    say "blackfish-linux-$n: $new in place"
    return
  fi
  [ -f "$old/.runner" ] || die "blackfish-linux-$n: neither $new nor a registration in $old"
  run rm -rf "$staging"
  run install -d -o root -g root -m 0700 "$staging"
  run rsync -a --exclude=/_work --exclude=/_home --exclude=/_tmp --exclude=/_diag --exclude=/.env \
    --exclude=/.path --exclude=/hooks "$old/" "$staging/"
  run chown -R "$user:$user" "$staging"
  run mv "$staging" "$new"
}

configure_runner() {
  local n="$1" new="$base/actions-runner-blackfish-$1" hook
  if $dry_run; then
    printf '+ as %s: mkdir %s/{_home,_tmp,_work,hooks}\n' "$user" "$new"
  else
    as_user mkdir -p "$new/_home" "$new/_tmp" "$new/_work" "$new/hooks"
  fi
  render_env "$n" | write_as_user 0600 "$new/.env"
  printf '%s\n' "$system_path" | write_as_user 0600 "$new/.path"
  for hook in job-started.sh job-cleanup.sh; do
    if $dry_run; then
      printf '+ as %s: write %s/hooks/%s (0700)\n' "$user" "$new" "$hook"
    else
      write_as_user 0700 "$new/hooks/$hook" <"$here/$hook"
    fi
  done
}

install_units() {
  run install -o root -g root -m 0644 "$here/system/blackfish-runner@.service" \
    "$here/system/blackfish-runner-heartbeat.service" \
    "$here/system/blackfish-runner-heartbeat.timer" "$unit_dir/"
  run install -o root -g root -m 0755 "$here/heartbeat.sh" "$opt/heartbeat.sh"
  run systemctl daemon-reload
}

save_token() {
  local token
  IFS= read -r token || true
  token="${token//[[:space:]]/}"
  [[ "$token" =~ ^(github_pat_|ghp_)[A-Za-z0-9_]+$ ]] ||
    die 'the token on stdin does not look like a GitHub token; nothing written'
  if $dry_run; then
    printf '+ write %s/heartbeat-token (root 0600, the token from stdin, not shown)\n' "$etc"
    return
  fi
  (umask 077 && printf '%s' "$token" >"$etc/heartbeat-token.new")
  mv -f "$etc/heartbeat-token.new" "$etc/heartbeat-token"
  say "heartbeat token saved in $etc/heartbeat-token"
}

# A runner is busy while its Runner.Worker runs a job.
wait_idle() {
  local n="$1" old="$owner_home/actions-runner-blackfish-$1" waited=0
  if $dry_run; then
    printf '+ wait until blackfish-linux-%s has no job (up to %ss)\n' "$n" "$idle_timeout"
    return
  fi
  while pgrep -f "^$old/bin/Runner.Worker" >/dev/null; do
    [ "$waited" -ge "$idle_timeout" ] &&
      die "blackfish-linux-$n still runs a job after ${idle_timeout}s; nothing changed for it"
    [ $((waited % 60)) = 0 ] && say "blackfish-linux-$n runs a job; waiting for it to finish"
    sleep 10
    waited=$((waited + 10))
  done
}

wait_listening() {
  local new="$1" waited=0
  if $dry_run; then
    printf '+ wait until %s/_diag says Listening for Jobs (up to %ss)\n' "$new" "$online_timeout"
    return 0
  fi
  while [ "$waited" -lt "$online_timeout" ]; do
    if grep -qs 'Listening for Jobs' "$new"/_diag/Runner_*.log; then
      return 0
    fi
    sleep 5
    waited=$((waited + 5))
  done
  return 1
}

switch_runner() {
  local n="$1" unit="blackfish-runner@$1.service"
  if ! $dry_run && systemctl is-active --quiet "$unit"; then
    say "blackfish-linux-$n already runs as $user"
    return
  fi
  wait_idle "$n"
  owner_systemctl disable --now "$unit"
  run systemctl enable --now "$unit"
  if ! wait_listening "$base/actions-runner-blackfish-$n"; then
    say "blackfish-linux-$n did not come online as $user; starting the owner's service again"
    run systemctl disable --now "$unit"
    arm_owner_runner "$n" 0
    owner_systemctl enable --now "$unit"
    die "blackfish-linux-$n: see journalctl -u $unit and $base/actions-runner-blackfish-$n/_diag. It runs as $owner again and refuses every job until this runs through, or --rollback lets it run jobs as $owner"
  fi
  say "blackfish-linux-$n runs as $user"
}

switch_heartbeat() {
  if ! $token_stdin && [ ! -s "$etc/heartbeat-token" ]; then
    say "no heartbeat token in $etc: the owner's heartbeat timer keeps running (rerun with --token-stdin to move it)"
    return
  fi
  if ! run systemctl start blackfish-runner-heartbeat.service; then
    say "the system heartbeat failed (journalctl -u blackfish-runner-heartbeat); the owner's keeps running"
    return
  fi
  run systemctl enable --now blackfish-runner-heartbeat.timer
  owner_systemctl disable --now blackfish-runner-heartbeat.timer
  say 'the heartbeat runs with its own token'
}

do_rollback() {
  local n
  run systemctl disable --now blackfish-runner-heartbeat.timer
  owner_systemctl enable --now blackfish-runner-heartbeat.timer
  for n in $(instances); do
    run systemctl disable --now "blackfish-runner@$n.service"
    arm_owner_runner "$n" 1
    owner_systemctl enable --now "blackfish-runner@$n.service"
  done
  say "the owner's runner services run again; $base and the system units are kept"
  say "their jobs run as $owner: BLACKFISH_RUNNER_OWNER_RUN=1 in each runner's .env, and each job's log warns about it; run this without --rollback to move them back"
}

main() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --dry-run) dry_run=true ;;
      --rollback) rollback=true ;;
      --token-stdin) token_stdin=true ;;
      --owner)
        owner="${2:?--owner needs a user}"
        shift
        ;;
      -h | --help)
        usage
        exit 0
        ;;
      *) die "unknown argument $1 (see --help)" ;;
    esac
    shift
  done
  check_machine
  if $rollback; then
    do_rollback
    return
  fi
  local n
  ensure_user
  $token_stdin && save_token
  ensure_tools
  for n in $(instances); do
    copy_runner "$n"
    configure_runner "$n"
  done
  install_units
  for n in $(instances); do
    switch_runner "$n"
  done
  switch_heartbeat
  say "done. Check: gh api repos/saltyfireball/orca/actions/runners. Undo: sudo bash $here/setup-runner-user.sh --rollback"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
