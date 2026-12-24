#!/usr/bin/env bash
# Fork (BAD-1943): attaches the Windows installers to a published fork release, reads the published
# feed with electron-updater as an installed app does, and writes the Windows section of the notes,
# in place of an earlier one. Shared by fork-sync.yml (publish-windows) and fork-windows-attach.yml.
#   windows-publish.sh VERSION DIR
# DIR holds the downloaded blackfish-windows-* artifacts. x64 is required; a missing arm64 is left
# out with a warning. Needs GH_TOKEN (contents: write), GITHUB_REPOSITORY, RUNNER_TEMP, and the
# repository checked out in the working directory.
set -euo pipefail

VERSION="${1:?usage: windows-publish.sh VERSION DIR}"
DIR="${2:?usage: windows-publish.sh VERSION DIR}"
REPO="${GITHUB_REPOSITORY:?set GITHUB_REPOSITORY to owner/name}"
TAG="v${VERSION}"
ROOT="$(pwd)"

# electron-updater and yaml only, for the feed check: no full install.
feed_dir="${RUNNER_TEMP:?}/feed-check"
mkdir -p "$feed_dir"
updater="$(node -p "const p = require('./package.json'); (p.dependencies ?? {})['electron-updater'] ?? p.devDependencies['electron-updater']")"
yaml="$(node -p "const p = require('./package.json'); (p.dependencies ?? {}).yaml ?? p.devDependencies.yaml")"
npm install --prefix "$feed_dir" --no-save --ignore-scripts "electron-updater@$updater" "yaml@$yaml"

shopt -s nullglob
ls -la "$DIR"
test -f "$DIR/blackfish-windows-setup.exe" || { echo "::error::No x64 installer was built"; exit 1; }
assets=()
arches=()
for suffix in '' '-arm64'; do
  installer="$DIR/blackfish-windows-setup${suffix}.exe"
  [ -f "$installer" ] || { echo "::warning::No Windows${suffix:- x64} installer; that arch is left out"; continue; }
  assets+=("$installer" "$installer.blockmap" "$DIR/latest${suffix}.yml" "$DIR/stable${suffix}.yml")
  if [ -z "$suffix" ]; then arches+=(x64); else arches+=(arm64); fi
done
# BAD-2065: worded from each build's signing record; a missing record fails before anything is attached.
notes="$RUNNER_TEMP/windows-notes.md"
node config/scripts/fork/windows-release-notes.mjs notes "$DIR" "${arches[@]}" >"$notes"
gh release upload "$TAG" "${assets[@]}" --clobber -R "$REPO"

url="https://github.com/${REPO}/releases/download/${TAG}/"
for arch in "${arches[@]}"; do
  (cd "$feed_dir" && node "$ROOT/config/scripts/fork/windows-update-feed.mjs" read "$url" "$VERSION" "$arch")
done

# BAD-2105: new installers may be signed differently from the ones they replace.
body="$RUNNER_TEMP/release-body.md"
gh release view "$TAG" -R "$REPO" --json body --jq .body >"$body"
node config/scripts/fork/windows-release-notes.mjs merge "$body" "$notes"
gh release edit "$TAG" -R "$REPO" --notes-file "$body"
