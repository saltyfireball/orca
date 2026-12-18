#!/usr/bin/env bash
# Fork (BAD-1943): the guards of fork-windows-attach.yml, before anything is built.
#   TAG=vM.m.p TEMPLATE_RUN_ID=RUN windows-attach-check.sh
# Fails unless TAG is a published, non-draft release of this repository with no Windows installer
# attached, HEAD is the tag's commit itself and the run was dispatched on the tag (GITHUB_REF, when
# set, is refs/tags/TAG), and TEMPLATE_RUN_ID is a fork-sync run of this repository with an
# unexpired orcad-template-fork artifact. BAD-1970: the installers match the reviewed tag and the
# release's macOS assets; a Windows fix made after the tag ships in a new release. Prints
# version=M.m.p (to $GITHUB_OUTPUT when set) and names the commit (to $GITHUB_STEP_SUMMARY when set).
# Needs GH_TOKEN, GITHUB_REPOSITORY, and a checkout with the tags (fetch-depth 0).
set -euo pipefail

REPO="${GITHUB_REPOSITORY:?set GITHUB_REPOSITORY to owner/name}"
TAG="${TAG:?set TAG to the release tag, vM.m.p}"
RUN="${TEMPLATE_RUN_ID:?set TEMPLATE_RUN_ID to the release run}"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/stdout}"

fail() {
  echo "::error::$1"
  exit 1
}

[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "The tag must be vM.m.p, got $TAG"
[[ "$RUN" =~ ^[0-9]+$ ]] || fail "The template run must be a run id, got $RUN"
version="${TAG#v}"
# Throws when Windows cannot hold the version even mapped.
node config/scripts/fork/windows-fork-version.cjs "$version" >/dev/null

release="$(gh api "repos/$REPO/releases/tags/$TAG")" || fail "No published release $TAG"
[ "$(jq -r .draft <<<"$release")" = false ] || fail "Release $TAG is a draft"
if jq -e '.assets[] | select(.name | startswith("blackfish-windows-setup"))' <<<"$release" >/dev/null; then
  fail "Release $TAG already has Windows installers; delete them first to replace them"
fi

tag_commit="$(git rev-parse "refs/tags/$TAG^{commit}")" || fail "No tag $TAG in the checkout"
head_commit="$(git rev-parse HEAD)"
[ "$head_commit" = "$tag_commit" ] ||
  fail "$head_commit is not $TAG ($tag_commit): dispatch the workflow on the tag (--ref $TAG); a later fix ships in a new release"
if [ -n "${GITHUB_REF:-}" ] && [ "$GITHUB_REF" != "refs/tags/$TAG" ]; then
  fail "Dispatched on $GITHUB_REF, not refs/tags/$TAG: dispatch the workflow on the tag (--ref $TAG)"
fi

run="$(gh api "repos/$REPO/actions/runs/$RUN")" || fail "No run $RUN"
[ "$(jq -r .path <<<"$run")" = .github/workflows/fork-sync.yml ] || fail "Run $RUN is not a fork-sync run"
artifact="$(gh api "repos/$REPO/actions/runs/$RUN/artifacts?name=orcad-template-fork" \
  --jq '[.artifacts[] | select(.expired == false)] | length')"
[ "$artifact" -ge 1 ] || fail "Run $RUN has no unexpired orcad-template-fork artifact"

echo "Attaching Windows installers to $TAG, built at its own commit $tag_commit." >>"$SUMMARY"

echo "version=$version"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "version=$version" >>"$GITHUB_OUTPUT"
fi
