#!/bin/bash
# Build, sign and attach the release tarball that setup/auto-update.sh installs.
#
#   scripts/sign-release.sh v3.2.130            # build + sign + upload to the GitHub release
#   scripts/sign-release.sh v3.2.130 --no-upload
#
# It also attaches a CycloneDX bill of materials for the backend, the frontend and the agent, made from the lockfiles
# in the tarball, and SHA256SUMS over all of these files, signed with the same key.
#
# Run AFTER the tag is pushed and the GitHub release exists as a DRAFT: releases are immutable, so files cannot be
# added once it is published. The private key
# stays on the release machine (default ~/.config/st0r-release/release_ed25519,
# override with ST0R_RELEASE_KEY) — never commit it or put it in CI secrets.
# Updates verify against /etc/st0r/release-signers (installed from
# setup/release-signers); fresh installs verify against the copy of the key in
# install.sh (RELEASE_SIGNERS). To rotate the key, ship the new public key in
# setup/release-signers AND install.sh in a release signed by the OLD key.
set -euo pipefail

TAG="${1:?usage: $0 <tag> [--no-upload]}"
UPLOAD=1; [ "${2:-}" = "--no-upload" ] && UPLOAD=0
KEY="${ST0R_RELEASE_KEY:-$HOME/.config/st0r-release/release_ed25519}"
REPO_ROOT=$(git rev-parse --show-toplevel)
OUT="${REPO_ROOT}/dist-release"
NAME="st0r-${TAG}.tar.gz"

cd "$REPO_ROOT"
git rev-parse -q --verify "refs/tags/${TAG}" >/dev/null || { echo "tag ${TAG} not found"; exit 1; }
[ -f "$KEY" ] || { echo "signing key not found: $KEY"; exit 1; }

TAG_VERSION=$(git show "${TAG}:VERSION" | tr -d '[:space:]')
[ "v${TAG_VERSION}" = "$TAG" ] || { echo "VERSION at ${TAG} is ${TAG_VERSION} — refusing to sign"; exit 1; }

mkdir -p "$OUT"
SBOMS=()
for part in backend frontend agent; do SBOMS+=("st0r-${TAG}-${part}.cdx.json"); done
rm -f "$OUT/$NAME" "$OUT/$NAME.sig" "$OUT/SHA256SUMS" "$OUT/SHA256SUMS.sig" "${SBOMS[@]/#/$OUT/}"
# git archive of the tag: reproducible from the tag, unlike GitHub's on-the-fly archives.
git archive --format=tar.gz --prefix="St0r-${TAG_VERSION}/" -o "$OUT/$NAME" "$TAG"
ssh-keygen -Y sign -q -f "$KEY" -n st0r-release "$OUT/$NAME"

# Verify with the signers file AT THE TAG — the one installs will have once they
# are on this release.
SIGNERS=$(mktemp); TREE=$(mktemp -d); trap 'rm -rf "$SIGNERS" "$TREE"' EXIT
git show "${TAG}:setup/release-signers" > "$SIGNERS"
ssh-keygen -Y verify -f "$SIGNERS" -I st0r-release -n st0r-release -s "$OUT/$NAME.sig" < "$OUT/$NAME"

# The bills of materials come from the signed tarball itself, not from this checkout. --package-lock-only: nothing is
# installed or run.
tar -xzf "$OUT/$NAME" -C "$TREE"
for part in backend frontend agent; do
  sbom="$OUT/st0r-${TAG}-${part}.cdx.json"
  (cd "$TREE/St0r-${TAG_VERSION}/$part" && npm sbom --sbom-format cyclonedx --package-lock-only) > "$sbom"
  node -e 'const b=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if (b.bomFormat!=="CycloneDX"||!b.components?.length) process.exit(1)' "$sbom" \
    || { echo "empty or invalid bill of materials for ${part}"; exit 1; }
done
(cd "$OUT" && sha256sum "$NAME" "$NAME.sig" "${SBOMS[@]}" > SHA256SUMS)
ssh-keygen -Y sign -q -f "$KEY" -n st0r-release "$OUT/SHA256SUMS"
ssh-keygen -Y verify -f "$SIGNERS" -I st0r-release -n st0r-release -s "$OUT/SHA256SUMS.sig" < "$OUT/SHA256SUMS"

echo "sha256: $(sha256sum "$OUT/$NAME" | cut -d' ' -f1)"
if [ "$UPLOAD" = 1 ]; then
  gh release upload "$TAG" "$OUT/$NAME" "$OUT/$NAME.sig" "${SBOMS[@]/#/$OUT/}" "$OUT/SHA256SUMS" "$OUT/SHA256SUMS.sig" --clobber
  echo "uploaded ${NAME}, its signature, the bills of materials and SHA256SUMS to release ${TAG}"
fi
