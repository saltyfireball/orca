#!/usr/bin/env bash
# Blackfish (BAD-1892): build the Blackfish iPhone app (Release) and upload it to TestFlight.
# Run on a Mac with Xcode 27.1 or later (the iOS 27.1 SDK is what lets the app fill a foldable
# iPhone's inner display) from the mobile/ folder of a checkout, after `pnpm install`.
#
# Secrets come from Infisical through `secret get`, are never printed, and the API key file lives
# in a private temp folder removed on exit:
#   ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_P8   App Store Connect API key (signs and uploads)
#   APPLE_TEAM_ID                           the Apple developer team
#   BLACKFISH_CLOUD_DOMAIN                  the Blackfish Cloud domain (push.<domain>, relay.<domain>)
# The bundle id is the domain reversed, then .blackfish (plugins/fork/blackfish-ios-identity.js),
# which is also the APNs topic push.<domain> sends to. The build number is a UTC timestamp.
# Feedback stays local: EXPO_PUBLIC_FEEDBACK_ENDPOINT_URL is cleared for the build.
#
# Usage: scripts/fork/blackfish-ios-testflight.sh [--no-upload]
#   --no-upload  archive and export only (no app record needed)
# After an upload it writes scripts/fork/testflight-build.json (the commit, version and build) for the
# release preflight's TestFlight check (BAD-1996); commit that change and land it on main.
# BLACKFISH_IOS_WIDGETS=0 leaves out the agents widget and its App Group.
# BLACKFISH_IOS_KEEP_ARCHIVE=DIR copies the .xcarchive there (it holds no key) for a later look.
# BLACKFISH_XCODE_JOBS=N caps xcodebuild's parallel jobs (less memory on a busy laptop).
# Signing needs the login keychain, so run it from a logged-in session (Terminal, or a launchd job in
# the gui/<uid> domain), not a plain ssh session, whose keychain stays locked.
set -euo pipefail

mobile="$(cd "$(dirname "$0")/../.." && pwd)"
upload=1
[ "${1:-}" = "--no-upload" ] && upload=0

need() {
  local v
  v="$(secret get "$1" 2>/dev/null || true)"
  if [ -z "$v" ]; then
    echo "Missing secret $1 in Infisical (run: printf %s VALUE | secret set $1)." >&2
    exit 1
  fi
  printf %s "$v"
}

command -v xcodebuild >/dev/null && xcodebuild -version >/dev/null 2>&1 || {
  echo "Xcode is not installed or not selected (xcode-select -s /Applications/Xcode.app)." >&2
  exit 1
}

key_id="$(need ASC_KEY_ID)"
issuer_id="$(need ASC_ISSUER_ID)"
team_id="$(need APPLE_TEAM_ID)"
domain="$(need BLACKFISH_CLOUD_DOMAIN)"
work="$(mktemp -d "${TMPDIR:-/tmp}/blackfish-testflight.XXXXXX")"
chmod 700 "$work"
key_file="$work/AuthKey_${key_id}.p8"
cleanup() { rm -rf "$work"; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
( umask 077; need ASC_KEY_P8 > "$key_file" )

export EXPO_PUBLIC_BLACKFISH_CLOUD_PROVIDER=blackfish
export EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN="$domain"
export BLACKFISH_APPLE_TEAM_ID="$team_id"
export BLACKFISH_IOS_BUILD_NUMBER="${BLACKFISH_IOS_BUILD_NUMBER:-$(date -u +%Y%m%d%H%M%S)}"
export ORCA_IOS_APS_ENVIRONMENT=production
export NODE_ENV=production
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=4096}"
unset EXPO_PUBLIC_FEEDBACK_ENDPOINT_URL
build="$BLACKFISH_IOS_BUILD_NUMBER"

cd "$mobile"
identity="$(node -e '
  const id = require("./plugins/fork/blackfish-ios-identity").blackfishIosIdentity()
  process.stdout.write(`${id.bundleId}\n${id.name}\n`)
')"
bundle_id="$(sed -n 1p <<<"$identity")"
app_name="$(sed -n 2p <<<"$identity")"
echo "== $app_name ($bundle_id), build $build"

# The agents widget extension (BLACKFISH_IOS_WIDGETS, SLRM-2387) shares an App Group with the app.
# The API cannot create that group: make it once in the developer portal (docs/blackfish-cloud.md),
# or build with BLACKFISH_IOS_WIDGETS=0 for an app without the widget.
asc_args=(--bundle-id "$bundle_id" --name "$app_name")
[ "${BLACKFISH_IOS_WIDGETS:-1}" = 0 ] || asc_args+=(--extension BlackfishWidgets)
asc_env=(ASC_KEY_ID="$key_id" ASC_ISSUER_ID="$issuer_id" ASC_KEY_PATH="$key_file")
if [ $upload = 1 ]; then
  env "${asc_env[@]}" node scripts/fork/asc-app-record.mjs "${asc_args[@]}"
else
  env "${asc_env[@]}" node scripts/fork/asc-app-record.mjs "${asc_args[@]}" || true
fi

archive="$work/Blackfish.xcarchive"
export_dir="$work/export"
log="$work/build.log"
auth=(-allowProvisioningUpdates -authenticationKeyPath "$key_file"
      -authenticationKeyID "$key_id" -authenticationKeyIssuerID "$issuer_id")

cat > "$work/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>$([ $upload = 1 ] && echo upload || echo export)</string>
  <key>teamID</key><string>$team_id</string>
  <key>signingStyle</key><string>automatic</string>
  <key>uploadSymbols</key><true/>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
PLIST

# Run a long step, print a line every 30 seconds, show the log tail on failure.
step() {
  local name="$1"; shift
  echo "== $name"
  : > "$log"
  "$@" > "$log" 2>&1 &
  local pid=$! t=0
  while kill -0 "$pid" 2>/dev/null; do
    sleep 30 & wait $! || true
    kill -0 "$pid" 2>/dev/null && { t=$((t + 30)); echo "   $name still running, ${t}s"; }
  done
  if ! wait "$pid"; then
    echo "$name FAILED. Last lines of the log (keys are never logged):" >&2
    tail -n 40 "$log" >&2
    exit 1
  fi
  echo "   $name done"
}

step prebuild npx expo prebuild --platform ios --clean --no-install
# CocoaPods from mobile/Gemfile when its bundle is installed, else the `pod` on PATH.
if bundle exec pod --version >/dev/null 2>&1; then
  pod=(bundle exec pod)
elif command -v pod >/dev/null; then
  pod=(pod)
else
  echo "CocoaPods is missing: run bundle install in mobile/, or install cocoapods 1.17.0." >&2
  exit 1
fi
export LANG="${LANG:-en_US.UTF-8}"
step pod-install bash -c 'cd ios && "$@" install' pod "${pod[@]}"
workspace="$(ls -d ios/*.xcworkspace | head -1)"
scheme="$(basename "$workspace" .xcworkspace)"

jobs=()
[ -n "${BLACKFISH_XCODE_JOBS:-}" ] && jobs=(-jobs "$BLACKFISH_XCODE_JOBS")
step archive xcodebuild ${jobs[@]+"${jobs[@]}"} -workspace "$workspace" -scheme "$scheme" -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$archive" \
  DEVELOPMENT_TEAM="$team_id" CODE_SIGN_STYLE=Automatic "${auth[@]}" archive
# Xcode's /usr/bin/rsync starts its other end by PATH, and a Homebrew rsync there refuses the
# flags it sends ("Copy failed"). The export runs on the system tools only.
step export env PATH=/usr/bin:/bin:/usr/sbin:/sbin xcodebuild -exportArchive -archivePath "$archive" \
  -exportOptionsPlist "$work/ExportOptions.plist" -exportPath "$export_dir" "${auth[@]}"
if [ -n "${BLACKFISH_IOS_KEEP_ARCHIVE:-}" ]; then
  mkdir -p "$BLACKFISH_IOS_KEEP_ARCHIVE"
  ditto "$archive" "$BLACKFISH_IOS_KEEP_ARCHIVE/Blackfish-$build.xcarchive"
  echo "Kept the archive in $BLACKFISH_IOS_KEEP_ARCHIVE/Blackfish-$build.xcarchive"
fi
if [ $upload = 1 ]; then
  echo "Uploaded $app_name build $build. It shows in TestFlight after Apple processes it (a few minutes)."
  # BAD-1996: the release preflight draws the TestFlight build's screens from each new commit's host
  # data, so it must know which commit that build is. Land this file's change on main.
  record="$mobile/scripts/fork/testflight-build.json"
  commit="$(git -C "$mobile" rev-parse HEAD)"
  [ -z "$(git -C "$mobile" status --porcelain --untracked-files=no)" ] ||
    echo "Warning: the checkout has uncommitted changes; the record names $commit, which lacks them." >&2
  RECORD="$record" COMMIT="$commit" BUILD="$build" node -e '
    const fs = require("fs")
    const file = process.env.RECORD
    const kept = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {}
    const version = require("./app.json").expo.version
    const next = { about: kept.about, commit: process.env.COMMIT, version, build: process.env.BUILD }
    fs.writeFileSync(file, JSON.stringify(next, null, 2) + "\n")
  '
  echo "Recorded the TestFlight build in $record ($commit). Commit it and land it on main."
else
  echo "Exported $app_name build $build (nothing uploaded; the export is removed on exit)."
fi
