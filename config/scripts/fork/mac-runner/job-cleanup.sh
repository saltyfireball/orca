#!/bin/bash
# Runs before and after every job on a blackfish-release Mac runner (ACTIONS_RUNNER_HOOK_JOB_STARTED
# and _COMPLETED in .env; FORK.md, Release runner, BAD-1901). Leaves nothing from one job for the
# next: the job's temp dir, any signing keychain it made, any process or launchd job still running
# from the runner's folders, and credentials a job may have written into the runner home. Caches
# (pnpm store, Electron downloads) in the runner home stay.
set -u
root="$(cd "$(dirname "$0")/.." && pwd)"
home="$root/_home"
tmp="$root/_tmp"

# Processes still running from the work, temp or home folders (orcad daemons, test servers).
# Matches only paths inside this runner, so nothing the owner runs is touched.
for signal in TERM KILL; do
  for pattern in "$root/_work/" "$tmp/" "$home/"; do
    for pid in $(pgrep -f -- "$pattern" || true); do
      [ "$pid" = "$$" ] && continue
      kill "-$signal" "$pid" 2>/dev/null || true
    done
  done
  [ "$signal" = TERM ] && sleep 2
done

# launchd jobs whose program lives in the runner's work, temp or home folders: in the login
# session's domain (a runner of the owner's) or the user domain (a runner of its own user, BAD-2018).
uid="$(id -u)"
launchctl list | awk 'NR>1 {print $3}' | while read -r label; do
  [ -n "$label" ] || continue
  for domain in "gui/$uid" "user/$uid"; do
    program="$(launchctl print "$domain/$label" 2>/dev/null | sed -n 's/^[[:space:]]*program = //p' | head -1)"
    # Never the runner's own service (runsvc.sh in the runner folder): only what a job started.
    case "$program" in
      "$root/_work/"* | "$tmp/"* | "$home/"*) launchctl bootout "$domain/$label" 2>/dev/null || true ;;
    esac
  done
done

# Signing keychains a job made (the job's search list lives in the runner home's preferences).
HOME="$home" security list-keychains -d user -s 2>/dev/null || true
find "$root/_work/_temp" -name '*.keychain-db' -print0 2>/dev/null | while IFS= read -r -d '' kc; do
  HOME="$home" security delete-keychain "$kc" 2>/dev/null || rm -f "$kc"
done
rm -rf "$home/Library/Keychains" "$home/.ssh" "$home/.config/gh" "$home/.npmrc" "$home/.gitconfig" \
  "$home/.git-credentials" "$home/.docker" "$home/.netrc"

# The runner empties _work/_temp itself; only its keychains are removed above.
rm -rf "$tmp"
# A job's keychain search list is saved in the home's Library/Preferences; without that
# folder `security list-keychains -s` saves nothing and codesign finds no identity.
mkdir -p "$tmp" "$home/Library/Preferences" "$home/Library/Keychains"
chmod 700 "$tmp" "$home"
exit 0
