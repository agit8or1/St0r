# Verify a release

The installer and the updater check the signature themselves and refuse a release that does not match. You can do the
same by hand. You need `ssh-keygen` (OpenSSH 8.1 or newer) and `curl`.

## Signature

```bash
V=3.2.176
B=https://github.com/agit8or1/St0r
curl -fLO $B/releases/download/v$V/st0r-v$V.tar.gz
curl -fLO $B/releases/download/v$V/st0r-v$V.tar.gz.sig
curl -fL -o release-signers https://raw.githubusercontent.com/agit8or1/St0r/v$V/setup/release-signers
ssh-keygen -lf <(cut -d' ' -f3- release-signers)
ssh-keygen -Y verify -f release-signers -I st0r-release -n st0r-release -s st0r-v$V.tar.gz.sig < st0r-v$V.tar.gz
```

The fourth command must show the fingerprint `SHA256:ekU72JrUNuf1aWHzgooguNYOrYhViRaR+NyI2pVyl+M`. The last must say
`Good "st0r-release" signature`. If either differs, do not install it, and
[report it privately](../../SECURITY.md#reporting-a-vulnerability).

The key comes from the same place as the release, so note the fingerprint when you first install and compare it later.

## Checksums and bills of materials

Since 3.2.172, each release also has:

- `SHA256SUMS` and `SHA256SUMS.sig`: digests of every attached file, signed with the same key;
- `st0r-vX-backend.cdx.json`, `-frontend.cdx.json` and `-agent.cdx.json`: the npm packages of each part, in CycloneDX
  format, made from the release's own lockfiles.

```bash
curl -fLO $B/releases/download/v$V/SHA256SUMS
curl -fLO $B/releases/download/v$V/SHA256SUMS.sig
ssh-keygen -Y verify -f release-signers -I st0r-release -n st0r-release -s SHA256SUMS.sig < SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS
```

They do not list UrBackup, MariaDB, nginx, Node.js or operating system packages. The desktop app inside the release
uses only Windows libraries and has no packages to list.

## What a signature does not tell you

It says who made the file, not that the code is free of defects. There is no build provenance for releases: GitHub's
attestations cover a source snapshot of each commit on `main`, not the release file. Windows does not know the
publisher of St0r Desktop and the installers St0r makes, and may warn.
