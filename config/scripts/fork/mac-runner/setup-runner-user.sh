#!/bin/bash
# Moves the blackfish-release Mac runners from the owner's LaunchAgents (svc.sh, BAD-1901) to a
# hidden standard user of their own, so a release job (freshly merged upstream code) cannot read the
# owner's home, ~/.ssh, gh login or login keychain (FORK.md, Mac runner user, BAD-2018). Run as root
# from the owner's login, in the owner's checkout:
#
#   sudo bash setup-runner-user.sh [--owner USER] [--dry-run] [--rollback]
#
# It creates the user _blackfishrunner and its group (no password, shell /usr/bin/false, hidden,
# not in admin, wheel or staff; home /private/var/blackfish-runner/home), checks that user cannot
# list the owner's home, installs a stable Rust toolchain for it with the system's rustup (the
# runners' RUSTUP_HOME was the owner's), and copies each owner runner folder registered as
# blackfish-release-mac-N once to /private/var/blackfish-runner/runner-N (its registration, not its
# work, home, temp or logs: the runner keeps its name and needs no new registration token), writes
# its .env, .path and hooks as that user, and its LaunchDaemon (UserName _blackfishrunner). Then,
# one runner at a time and only while it has no job, it boots out and disables the owner's
# LaunchAgent and bootstraps the daemon; when that does not say "Listening for Jobs" within three
# minutes the daemon is booted out and the owner's agent started again, with hooks that refuse its
# jobs. The owner's agents and runner folders stay in place, disabled: --rollback starts them again
# and sets BLACKFISH_RUNNER_OWNER_RUN=1 in their .env, so their jobs run as the owner, each with a
# warning (BAD-2054). Running it again is safe: what is in place already is kept.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
user='_blackfishrunner'
name_pattern='^blackfish-release-mac-([0-9]+)$'
repo_url='https://github.com/saltyfireball/orca'
# Overridable for the dry-run tests only; the daemons name these paths.
base="${BLACKFISH_SETUP_BASE:-/private/var/blackfish-runner}"
daemon_dir="${BLACKFISH_SETUP_DAEMON_DIR:-/Library/LaunchDaemons}"
log_dir="${BLACKFISH_SETUP_LOG_DIR:-/Library/Logs/blackfish-runner}"
idle_timeout="${BLACKFISH_SETUP_IDLE_TIMEOUT:-3600}"
online_timeout="${BLACKFISH_SETUP_ONLINE_TIMEOUT:-180}"
system_path='/opt/homebrew/bin:/opt/homebrew/sbin:/opt/homebrew/opt/rustup/bin:/usr/local/bin:/System/Cryptexes/App/usr/bin:/usr/bin:/bin:/usr/sbin:/sbin'
# staff: macOS makes every home 0750 owner:staff, so a member reads them all.
admin_groups='admin wheel staff'

dry_run=false
rollback=false
owner="${SUDO_USER:-}"
owner_home=''
owner_uid=''

say() { printf 'setup-runner-user: %s\n' "$*"; }
die() {
  say "$*" >&2
  exit 1
}

usage() {
  sed -n '2,21p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

# A change to the machine; printed instead under --dry-run.
run() {
  if $dry_run; then
    printf '+ %s\n' "$*"
  else
    "$@"
  fi
}

# The daemon's umask is 022 (18), as launchd gives the owner's agent: a stricter one would ship an
# app only its builder can read. The account has no login shell; SHELL in .env gives jobs the shell
# the owner's runner had, for tools that start one.

# A command as the runner user (or the owner), from /: sudo keeps root's working folder (often the owner's home or
# checkout, which that user cannot enter).
as_who() {
  local who="$1"
  shift
  (cd / && sudo -u "$who" -- "$@")
}
as_user() { as_who "$user" "$@"; }
# The owner's own runner folder is theirs, so root writes nothing there either (BAD-2054).
as_owner() { as_who "$owner" "$@"; }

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

# Writes stdin to PATH as root, mode 0644 (a LaunchDaemon plist).
write_root() {
  local path="$1"
  if $dry_run; then
    printf '+ write %s (root 0644)\n' "$path"
    sed 's/^/    /'
    return
  fi
  cat >"$path.new"
  chown root:wheel "$path.new"
  chmod 0644 "$path.new"
  plutil -lint -s "$path.new" || die "$path.new is not a valid plist"
  mv -f "$path.new" "$path"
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

# BAD-2054: before the owner's agent starts again it gets this repository's hooks, which refuse a
# job run as anyone but $user unless its .env sets BLACKFISH_RUNNER_OWNER_RUN=1. --rollback sets it
# (each job's log then warns that it runs as the owner); a failed switch does not, so that runner
# takes no job until it is moved or rolled back.
arm_owner_runner() {
  local n="$1" owner_run="$2" old hook
  old="$(owner_folder "$n")"
  if [ -z "$old" ]; then
    say "blackfish-release-mac-$n: no owner runner folder to arm"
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

dscl_value() {
  dscl . -read "$1" "$2" 2>/dev/null | sed -n "s/^$2: //p" | head -1
}

# The owner's runner folders registered to this repository as blackfish-release-mac-N, as "N DIR".
owner_runners() {
  local dir file name
  for file in "$owner_home"/*/.runner; do
    [ -f "$file" ] || continue
    dir="${file%/.runner}"
    grep -q "\"gitHubUrl\": *\"$repo_url\"" "$file" || continue
    name="$(sed -n 's/.*"agentName": *"\([^"]*\)".*/\1/p' "$file" | head -1)"
    [[ "$name" =~ $name_pattern ]] && echo "${BASH_REMATCH[1]} $dir"
  done | sort -n -k1,1 -u
}

instances() {
  local n dir
  {
    owner_runners | cut -d' ' -f1
    for dir in "$base"/runner-*; do
      n="${dir##*/runner-}"
      [[ "$n" =~ ^[0-9]+$ ]] && [ -f "$dir/.runner" ] && echo "$n"
    done
  } | sort -nu
}

owner_folder() {
  owner_runners | awk -v n="$1" '$1 == n { sub(/^[0-9]+ /, ""); print; exit }'
}

daemon_label() { echo "blackfish-runner.release-mac-$1"; }
agent_label() { echo "actions.runner.saltyfireball-orca.blackfish-release-mac-$1"; }
agent_plist() { echo "$owner_home/Library/LaunchAgents/$(agent_label "$1").plist"; }

render_env() {
  local n="$1" folder="$base/runner-$1" old java=''
  old="$(owner_folder "$n")"
  # The owner's Java stays when it lives outside the owner's home (Homebrew's openjdk).
  if [ -n "$old" ] && [ -f "$old/.env" ]; then
    java="$(sed -n 's/^JAVA_HOME=//p' "$old/.env" | head -1)"
    case "$java" in "$owner_home"/* | *..*) java='' ;; esac
  fi
  cat <<EOF
LANG=en_US.UTF-8
PATH=$system_path
SHELL=/bin/zsh
HOME=$folder/_home
TMPDIR=$folder/_tmp
RUSTUP_HOME=$base/rustup
CARGO_HOME=$folder/_home/.cargo
${java:+JAVA_HOME=$java
}ACTIONS_RUNNER_HOOK_JOB_STARTED=$folder/hooks/job-started.sh
ACTIONS_RUNNER_HOOK_JOB_COMPLETED=$folder/hooks/job-cleanup.sh
BLACKFISH_RUNNER_ISOLATED=1
EOF
}

render_daemon() {
  local n="$1" folder="$base/runner-$1" label
  label="$(daemon_label "$1")"
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$label</string>
  <key>ProgramArguments</key>
  <array>
    <string>$folder/runsvc.sh</string>
  </array>
  <key>UserName</key>
  <string>$user</string>
  <key>GroupName</key>
  <string>$user</string>
  <key>InitGroups</key>
  <true/>
  <key>Umask</key>
  <integer>18</integer>
  <key>WorkingDirectory</key>
  <string>$folder</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>$log_dir/runner-$n.out.log</string>
  <key>StandardErrorPath</key>
  <string>$log_dir/runner-$n.err.log</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>ACTIONS_RUNNER_SVC</key>
    <string>1</string>
  </dict>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>SessionCreate</key>
  <true/>
</dict>
</plist>
EOF
}

check_machine() {
  [ "$(uname -s)" = Darwin ] || die 'macOS only'
  if ! $dry_run; then
    [ "$(id -u)" = 0 ] || die 'run it as root (sudo bash setup-runner-user.sh), or with --dry-run'
    local tool
    for tool in dscl dsmemberutil rsync launchctl plutil sudo; do
      command -v "$tool" >/dev/null || die "needs $tool"
    done
  fi
  [ -n "$owner" ] && [ "$owner" != root ] ||
    die 'no owner: run it through sudo from the owner'\''s login, or pass --owner USER'
  owner_home="${BLACKFISH_SETUP_OWNER_HOME:-$(dscl_value "/Users/$owner" NFSHomeDirectory)}"
  owner_uid="$(dscl_value "/Users/$owner" UniqueID)"
  [ -d "$owner_home" ] || die "no home folder for $owner"
  [[ "$owner_uid" =~ ^[0-9]+$ ]] || die "no uid for $owner"
  [ -n "$(instances)" ] ||
    die "no runner folder registered as blackfish-release-mac-N in $owner_home or $base"
}

# The first id from 401 to 499 that no user and no group has: under 500, so macOS hides it.
free_id() {
  local used id
  used="$({
    dscl . -list /Users UniqueID
    dscl . -list /Groups PrimaryGroupID
  } 2>/dev/null | awk '{print $2}')"
  for id in $(seq 401 499); do
    printf '%s\n' "$used" | grep -qxF "$id" || {
      echo "$id"
      return
    }
  done
  die 'no free id from 401 to 499'
}

check_groups() {
  local group gid
  gid="$(dscl_value "/Users/$user" PrimaryGroupID)"
  case "$gid" in 0 | 20 | 80) die "$user has the primary group $gid: give it a group of its own" ;; esac
  for group in $admin_groups; do
    if dsmemberutil checkmembership -U "$user" -G "$group" 2>/dev/null | grep -q 'is a member'; then
      die "$user is in the group $group: take it out, then run this again"
    fi
  done
}

ensure_user() {
  if dscl . -read "/Users/$user" >/dev/null 2>&1; then
    check_groups
    say "user $user exists"
  else
    local id
    id="$(free_id)"
    run dscl . -create "/Groups/$user"
    run dscl . -create "/Groups/$user" PrimaryGroupID "$id"
    run dscl . -create "/Groups/$user" RealName 'Blackfish runner'
    run dscl . -create "/Groups/$user" Password '*'
    run dscl . -create "/Users/$user"
    run dscl . -create "/Users/$user" UniqueID "$id"
    run dscl . -create "/Users/$user" PrimaryGroupID "$id"
    run dscl . -create "/Users/$user" UserShell /usr/bin/false
    run dscl . -create "/Users/$user" NFSHomeDirectory "$base/home"
    run dscl . -create "/Users/$user" RealName 'Blackfish runner'
    run dscl . -create "/Users/$user" Password '*'
    run dscl . -create "/Users/$user" IsHidden 1
    $dry_run || check_groups
  fi
  run install -d -o root -g wheel -m 0755 "$base" "$log_dir"
  run install -d -o "$user" -g "$user" -m 0700 "$base/home" "$base/rustup"
}

# The point of the move: refuse to go on while the new user can list the owner's home.
check_isolated() {
  if $dry_run; then
    printf '+ check that %s cannot list %s\n' "$user" "$owner_home"
    return
  fi
  if as_user /bin/ls "$owner_home" >/dev/null 2>&1; then
    die "$user can list $owner_home: make it 0750 or 0700 (chmod go-rwx), then run this again"
  fi
}

# Cargo builds the native helpers; the owner's toolchains are out of reach now.
ensure_rust() {
  local rustup=/opt/homebrew/opt/rustup/bin/rustup
  if [ ! -x "$rustup" ]; then
    say "no rustup at $rustup: install it (brew install rustup), then run this again for the toolchain"
    return
  fi
  if ! $dry_run && compgen -G "$base/rustup/toolchains/stable-*" >/dev/null; then
    say 'Rust toolchain in place'
    return
  fi
  if $dry_run; then
    printf '+ as %s: rustup toolchain install stable --profile minimal (RUSTUP_HOME=%s/rustup)\n' \
      "$user" "$base"
    return
  fi
  as_user env -i PATH="$system_path" HOME="$base/home" RUSTUP_HOME="$base/rustup" \
    CARGO_HOME="$base/rustup/cargo" "$rustup" toolchain install stable --profile minimal ||
    die "installing the Rust toolchain as $user failed (above); no runner was moved"
  as_user env -i PATH="$system_path" HOME="$base/home" RUSTUP_HOME="$base/rustup" \
    CARGO_HOME="$base/rustup/cargo" "$rustup" default stable
}

# The first time only: the runner program and its registration, nothing a job left. Copied into a
# root-owned staging folder, handed to the user, then renamed into place.
copy_runner() {
  local n="$1" old new="$base/runner-$1" staging="$base/.staging-$1"
  old="$(owner_folder "$n")"
  if [ -e "$new" ]; then
    say "blackfish-release-mac-$n: $new in place"
    return
  fi
  [ -n "$old" ] && [ -f "$old/.runner" ] ||
    die "blackfish-release-mac-$n: neither $new nor a registration in $owner_home"
  run rm -rf "$staging"
  run install -d -o root -g wheel -m 0700 "$staging"
  run rsync -a --exclude=/_work --exclude=/_home --exclude=/_tmp --exclude=/_diag --exclude=/.env \
    --exclude=/.path --exclude=/.service --exclude=/hooks "$old/" "$staging/"
  run chown -R "$user:$user" "$staging"
  run chmod 0700 "$staging"
  run mv "$staging" "$new"
}

configure_runner() {
  local n="$1" new="$base/runner-$1" hook
  if $dry_run; then
    printf '+ as %s: mkdir %s/{_home,_tmp,_work,hooks}\n' "$user" "$new"
  else
    as_user mkdir -p "$new/_home/Library/Preferences" "$new/_home/Library/Keychains" "$new/_tmp" \
      "$new/_work" "$new/hooks"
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
  # launchd writes the logs; the user cannot swap them for a link in the root-owned folder.
  local log
  for log in "$log_dir/runner-$n.out.log" "$log_dir/runner-$n.err.log"; do
    run touch "$log"
    run chown "$user:$user" "$log"
    run chmod 0640 "$log"
  done
  render_daemon "$n" | write_root "$daemon_dir/$(daemon_label "$n").plist"
}

# A runner is busy while its Runner.Worker runs a job.
wait_idle() {
  local n="$1" old waited=0
  old="$(owner_folder "$n")"
  if $dry_run; then
    printf '+ wait until blackfish-release-mac-%s has no job (up to %ss)\n' "$n" "$idle_timeout"
    return
  fi
  [ -n "$old" ] || return 0
  while pgrep -f "^$old/bin/Runner.Worker" >/dev/null; do
    [ "$waited" -ge "$idle_timeout" ] &&
      die "blackfish-release-mac-$n still runs a job after ${idle_timeout}s; nothing changed for it"
    [ $((waited % 60)) = 0 ] && say "blackfish-release-mac-$n runs a job; waiting for it to finish"
    sleep 10
    waited=$((waited + 10))
  done
}

# Only a log written after STAMP counts: an earlier run's (before a rollback) says it too.
wait_listening() {
  local new="$1" stamp="$2" waited=0 log
  if $dry_run; then
    printf '+ wait until %s/_diag says Listening for Jobs (up to %ss)\n' "$new" "$online_timeout"
    return 0
  fi
  while [ "$waited" -lt "$online_timeout" ]; do
    for log in $(find "$new/_diag" -name 'Runner_*.log' -newer "$stamp" 2>/dev/null); do
      grep -qs 'Listening for Jobs' "$log" && return 0
    done
    sleep 5
    waited=$((waited + 5))
  done
  return 1
}

start_owner_agent() {
  local n="$1"
  if ! $dry_run && launchctl print "gui/$owner_uid/$(agent_label "$n")" >/dev/null 2>&1; then
    say "$(agent_label "$n") already runs"
    return
  fi
  run launchctl enable "gui/$owner_uid/$(agent_label "$n")"
  if [ -f "$(agent_plist "$n")" ] || $dry_run; then
    run launchctl bootstrap "gui/$owner_uid" "$(agent_plist "$n")" ||
      say "could not start $(agent_label "$n") (is $owner logged in?); it starts at the next login"
  fi
}

stop_owner_agent() {
  local n="$1"
  run launchctl bootout "gui/$owner_uid/$(agent_label "$n")" || true
  run launchctl disable "gui/$owner_uid/$(agent_label "$n")"
}

switch_runner() {
  local n="$1" label stamp
  label="$(daemon_label "$n")"
  if ! $dry_run && launchctl print "system/$label" >/dev/null 2>&1; then
    say "blackfish-release-mac-$n already runs as $user"
    return
  fi
  wait_idle "$n"
  stamp="$(mktemp -t blackfish-runner-switch)"
  stop_owner_agent "$n"
  run launchctl enable "system/$label"
  run launchctl bootstrap system "$daemon_dir/$label.plist"
  if ! wait_listening "$base/runner-$n" "$stamp"; then
    rm -f "$stamp"
    say "blackfish-release-mac-$n did not come online as $user; starting the owner's agent again"
    run launchctl bootout "system/$label" || true
    run launchctl disable "system/$label"
    arm_owner_runner "$n" 0
    start_owner_agent "$n"
    die "blackfish-release-mac-$n: see $log_dir/runner-$n.err.log and $base/runner-$n/_diag. It runs as $owner again and refuses every job until this runs through, or --rollback lets it run jobs as $owner"
  fi
  rm -f "$stamp"
  say "blackfish-release-mac-$n runs as $user"
}

do_rollback() {
  local n label
  for n in $(instances); do
    label="$(daemon_label "$n")"
    run launchctl bootout "system/$label" || true
    run launchctl disable "system/$label"
    arm_owner_runner "$n" 1
    start_owner_agent "$n"
  done
  say "the owner's runner agents run again; $base, $user and the daemon plists are kept"
  say "their jobs run as $owner: BLACKFISH_RUNNER_OWNER_RUN=1 in each runner's .env, and each job's log warns about it; run this without --rollback to move them back"
}

main() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --dry-run) dry_run=true ;;
      --rollback) rollback=true ;;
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
  check_isolated
  ensure_rust
  for n in $(instances); do
    copy_runner "$n"
    configure_runner "$n"
  done
  for n in $(instances); do
    switch_runner "$n"
  done
  say "done. Check: gh api repos/saltyfireball/orca/actions/runners. Undo: sudo bash $here/setup-runner-user.sh --rollback"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
