#!/usr/bin/env bash
# Imports the Apple Developer ID Application identity (and the notarization API key when
# NOTARIZE=true) for the fork's Mac build (BAD-971, FORK.md "Signing"). Runs only when mac-signing-mode.mjs chose developer-id.
# Reads FORK_MAC_DEVID_P12_B64, FORK_MAC_DEVID_P12_PASSWORD and, for notarization, FORK_APPLE_API_KEY_P8_B64,
# FORK_APPLE_API_KEY_ID and FORK_APPLE_API_ISSUER from the environment; writes the settings the
# later steps need to $GITHUB_ENV. Nothing here names a person or a team: the identity is found in
# the imported keychain and picked by its SHA-1, the team id is read from its certificate.
set -euo pipefail

dir="$RUNNER_TEMP/fork-signing"
mkdir -p "$dir"
keychain="$dir/fork-signing.keychain-db"
keychain_password="$(openssl rand -hex 24)"

printf %s "$FORK_MAC_DEVID_P12_B64" | base64 -D >"$dir/devid.p12"
security create-keychain -p "$keychain_password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security import "$dir/devid.p12" -k "$keychain" -P "$FORK_MAC_DEVID_P12_PASSWORD" -T /usr/bin/codesign
rm -f "$dir/devid.p12"
security set-key-partition-list -S apple-tool:,apple: -s -k "$keychain_password" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain" $(security list-keychains -d user | tr -d '"')

# Apple's own chain makes the identity valid, so no system trust step is needed.
identities="$(security find-identity -v -p codesigning "$keychain" | grep 'Developer ID Application' || true)"
count="$(printf %s "$identities" | grep -c . || true)"
if [ "$count" != "1" ]; then
  echo "::error::Expected exactly one valid Developer ID Application identity in the p12, found $count"
  security find-identity -v -p codesigning "$keychain"
  exit 1
fi
sha1="$(printf %s "$identities" | awk '{print $2}')"

security find-certificate -c 'Developer ID Application' -p "$keychain" >"$dir/devid.pem"
cert_sha1="$(openssl x509 -in "$dir/devid.pem" -noout -fingerprint -sha1 | sed 's/^.*=//' | tr -d ':' | tr 'A-F' 'a-f')"
if [ "$cert_sha1" != "$(printf %s "$sha1" | tr 'A-F' 'a-f')" ]; then
  echo "::error::The p12 holds more than one Developer ID certificate; export only the one to sign with"
  exit 1
fi
team="$(openssl x509 -in "$dir/devid.pem" -noout -subject -nameopt RFC2253 | node config/scripts/fork/mac-signing-mode.mjs team-id)"
rm -f "$dir/devid.pem"

# BAD-2018: on the release runner's own user (a LaunchDaemon, no login session) codesign must reach
# the key in this keychain without a prompt. Signing a scratch file proves it here, in seconds,
# instead of as errSecInternalComponent at the end of the build.
printf 'signing check\n' >"$dir/signing-check"
if ! codesign --force --sign "$sha1" --keychain "$keychain" --timestamp=none "$dir/signing-check"; then
  echo "::error::codesign cannot use the imported identity (keychain locked or key partition list unset)"
  exit 1
fi
rm -f "$dir/signing-check"

{
  echo "CSC_NAME=$sha1"
  # electron-builder passes it to codesign as --keychain, so the build does not rely on the
  # user's keychain search list.
  echo "CSC_KEYCHAIN=$keychain"
  echo "ORCA_MAC_RELEASE=1"
  echo "ORCA_MAC_TEAM_ID=$team"
  echo "FORK_MAC_SIGNING_SHA1=$sha1"
} >>"$GITHUB_ENV"

# Without the key electron-builder skips notarization (the app is still signed and hardened).
if [ "${NOTARIZE:-false}" = "true" ]; then
  key_file="$dir/AuthKey_${FORK_APPLE_API_KEY_ID}.p8"
  (umask 077 && printf %s "$FORK_APPLE_API_KEY_P8_B64" | base64 -D >"$key_file")
  {
    echo "APPLE_API_KEY=$key_file"
    echo "APPLE_API_KEY_ID=$FORK_APPLE_API_KEY_ID"
    echo "APPLE_API_ISSUER=$FORK_APPLE_API_ISSUER"
  } >>"$GITHUB_ENV"
  echo "Developer ID identity $sha1 imported; notarization key $FORK_APPLE_API_KEY_ID ready"
else
  echo "Developer ID identity $sha1 imported; no App Store Connect key, so the build is not notarized"
fi
