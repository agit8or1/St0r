#!/bin/bash
# St0r (UrBackup GUI) - Universal Installer
# Installs UrBackup Server and/or St0r GUI

set -e

# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/agit8or1/St0r/main/install.sh | sudo bash
#   ... | sudo bash -s -- --domain backup.example.com [--email you@example.com]
#   sudo ./install.sh [--domain backup.example.com] [--email you@example.com]   (from a checkout)
#
#   St0r is served over HTTPS. Without options a new install gets a self-signed
#   certificate (browsers warn once until you trust it) and HTTP only redirects.
#   It never falls back to plain HTTP when a domain or certificate is missing.
#   --domain NAME      trusted Let's Encrypt certificate for NAME (Certbot; NAME must
#                      resolve to this server and port 80 be reachable). If Certbot
#                      fails, the self-signed certificate is used, never plain HTTP.
#   --email ADDR       address for Let's Encrypt expiry notices (optional)
#   --cert FILE --key FILE [--ca FILE]
#                      your own certificate, e.g. from an internal CA with private DNS.
#                      FILE is PEM (certificate plus intermediates). --ca names the CA
#                      that issued it; St0r then also trusts that CA for its own
#                      outbound connections (NODE_EXTRA_CA_CERTS). With --domain NAME
#                      the certificate must cover NAME. Expired, not-yet-valid,
#                      mismatched or unverifiable certificates are refused.
#   --self-signed      (re)generate the St0r site with the self-signed certificate;
#                      use it to move an existing plain-HTTP install to HTTPS
#   --behind-proxy --trusted-proxy ADDR[,ADDR...]
#                      a reverse proxy you run terminates TLS. ADDR is its IP address
#                      or CIDR block; only those addresses may connect to St0r's plain
#                      HTTP port and only their X-Forwarded-* headers are believed.
#                      --public-url https://NAME names the address users open.
#   --dev-http         development only: plain HTTP on 127.0.0.1, no TLS
#   --no-https         old name of --behind-proxy (now also needs --trusted-proxy)
#
#   On an existing install, --self-signed, --cert, --behind-proxy and --dev-http
#   replace the St0r nginx site (the old one is kept as a .bak file).
# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

# The St0r release signing key. Downloaded releases are verified against THIS
# copy, which travels inside install.sh itself — never against a key that came
# with the download. Must match setup/release-signers (a test checks this).
RELEASE_SIGNERS='st0r-release namespaces="st0r-release" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIN1ko4rKhmr/4qNxgpu/whY1yZb2ICPeafA6Tw/sYhJH'
RELEASE_DOWNLOAD_BASE="https://github.com/agit8or1/St0r/releases/download"

# verify_release <tarball> <signature> [signers-file]
# Succeeds only if <signature> is a valid st0r-release signature of <tarball>
# by the key above (or by the given signers file — used by the tests).
verify_release() {
    local tarball="$1" sig="$2" signers="${3:-}" tmp="" rc=0
    command -v ssh-keygen >/dev/null 2>&1 || { echo "ERROR: ssh-keygen not found (apt-get install openssh-client)"; return 1; }
    if [ -z "$signers" ]; then
        tmp=$(mktemp)
        printf '%s\n' "$RELEASE_SIGNERS" > "$tmp"
        signers="$tmp"
    fi
    ssh-keygen -Y verify -f "$signers" -I st0r-release -n st0r-release -s "$sig" < "$tarball" >/dev/null 2>&1 || rc=1
    [ -n "$tmp" ] && rm -f "$tmp"
    return $rc
}

# fetch_verified_release <version> <dest-dir>
# Downloads the signed release asset st0r-v<version>.tar.gz and its .sig,
# verifies the signature, and only then extracts it into <dest-dir>. Refuses
# (returns 1, extracts nothing) on any failure. GitHub's auto-generated
# source archives are not used: nothing vouches for them.
fetch_verified_release() {
    local version="$1" dest="$2" work name url inner
    name="st0r-v${version}.tar.gz"
    url="${RELEASE_DOWNLOAD_BASE}/v${version}/${name}"
    work=$(mktemp -d)
    if ! curl -fsSL "$url" -o "$work/$name" || ! curl -fsSL "${url}.sig" -o "$work/$name.sig"; then
        echo "ERROR: could not download the signed release v${version}:"
        echo "  $url (+ .sig)"
        echo "  Releases before 3.2.130 are not signed; install those from a checkout."
        rm -rf "$work"
        return 1
    fi
    if ! verify_release "$work/$name" "$work/$name.sig"; then
        echo "ERROR: signature check FAILED for ${name} — refusing to install it."
        rm -rf "$work"
        return 1
    fi
    mkdir -p "$dest"
    tar -xzf "$work/$name" -C "$dest" --strip-components=1 --no-same-owner
    rm -rf "$work"
    # A validly signed OLD release re-published under a new tag would pass the
    # signature check, so the version inside must match.
    inner=$(tr -d '[:space:]' < "$dest/VERSION" 2>/dev/null || true)
    if [ "$inner" != "$version" ]; then
        echo "ERROR: release v${version} contains VERSION '${inner}' — refusing to install it."
        rm -rf "$dest"
        return 1
    fi
    echo "  ✓ Signature verified (St0r release key)"
}

# install_nginx_site <template> <site-file>
# Writes the St0r site only if there is none yet. An existing one is kept as
# it is: Certbot (or you) may have added the HTTPS server block to it.
install_nginx_site() {
    local template="$1" site="$2"
    if [ -e "$site" ]; then
        echo "  ✓ Keeping existing nginx site $site (not overwritten)"
        echo "    Template for comparison: $template"
        return 0
    fi
    cp "$template" "$site"
    echo "  ✓ Installed nginx site $site"
}

# >>> UrBackup package source for Debian: the same lines are in install.sh and setup/st0r-helper.sh (a test checks this)
# UrBackup's maintainer publishes signed Debian packages on the openSUSE Build Service. This is the key that signs them,
# home:uroni OBS Project, AA0A 74CA 1716 BDA9 8C71 04CD 60EE 7A4D 9B48 3075, valid until 2028-08-18. apt accepts it for
# this source only.
URBACKUP_SOURCE_KEY='-----BEGIN PGP PUBLIC KEY BLOCK-----

mQENBFmUTcoBCAClybwJng/w8+9jBKjlmDSGYwPfKYy062QHd3JlOn45BcE2IDiy
fe9cRhS80f2KjF7o9e9cq6HUtnH78ZmOyvNgmkbuSKy5sH0LYkvrnvNQrldBAray
857Q8dkSwN6uCFgcLBTfWrM/oDjVfKzMD0Kt1L6sGlMKcbB1ZdYdhL7x70d3rx8r
EbFtOBeXh05kftvz6pW8q73ljm5npCs3pUH8QnzQix0oq4l0TI0C36UYDBA4qGVG
GdN7ORxj7hWiCNhl117bohxpw1wF5VtykYap6tJfH0kZZIDypzauf3eaZzxSqVY2
AwPeQXzBI/emclR0WMx8hKTP57vlW0JedtWhABEBAAG0NmhvbWU6dXJvbmkgT0JT
IFByb2plY3QgPGhvbWU6dXJvbmlAYnVpbGQub3BlbnN1c2Uub3JnPokBPgQTAQgA
KAUCailc+AIbAwUJFLO/LgYLCQgHAwIGFQgCCQoLBBYCAwECHgECF4AACgkQYO56
TZtIMHX5Egf9F2REdhljX5ZXfop3hY3uG6FH8YiHChClO4AE0WIcGE7sELUu+vun
qev8fQ0nsb9cD6MGs7wXA447Vw9osqmbXbpV0eIi/U+dttcU32U8XAVXk6dvXtF/
30AUQnuzyB8gmm1YBZ3VWimMAcEofn4nNMgEKDMq08l6EVBAv4WhPoms6mQf0DXn
oOklPsvE1HfIq0GKz5u3+xq2e5TikDth5pX7FYnM1kgoYi9m2f9JovX9Ya+dVp25
jl7HKsxTZW8YAs3azxP3p9LUoMGSEC/Pf4qJfcdJdZKVrtFB6kKZHWzu2xKkND4j
xkSTvJrQ7w9GK/rzUlqg8chccpiCZ3wG14hGBBMRAgAGBQJZlE3KAAoJEDswEbdr
nWUjhrgAn2rLa/PuzJSRuRMicOAkHoBdjMXSAKCg6KcvoIaLWUMVws3vQf7Q2xiW
yQ==
=995+
-----END PGP PUBLIC KEY BLOCK-----'
URBACKUP_SOURCE_FILE=/etc/apt/sources.list.d/st0r-urbackup.sources
URBACKUP_PIN_FILE=/etc/apt/preferences.d/st0r-urbackup

# urbackup_debian_suite [os-release]: the source's name for this server, or failure when it has no packages for it.
urbackup_debian_suite() {
  local release arch
  # shellcheck source=/dev/null  # the target system's file, not part of this repository
  release=$(. "${1:-/etc/os-release}" 2>/dev/null && printf '%s %s' "${ID:-}" "${VERSION_ID:-}") || return 1
  arch=$(dpkg --print-architecture 2>/dev/null) || return 1
  case "$release" in "debian 12"|"debian 13") ;; *) return 1 ;; esac
  case "$arch" in amd64|arm64|armhf) ;; *) return 1 ;; esac
  printf 'Debian_%s\n' "${release#debian }"
}

# write_urbackup_debian_source <suite>: the source, and a pin so that apt takes only urbackup-server from it.
write_urbackup_debian_source() {
  local suite="$1"
  {
    printf '%s\n' "# Written by St0r: UrBackup's own packages for Debian. To stop using it, delete this file" \
      "# and $URBACKUP_PIN_FILE, or add the line \"Enabled: no\"." \
      "Types: deb" "URIs: https://download.opensuse.org/repositories/home:/uroni/${suite}/" "Suites: ./" "Signed-By:"
    sed -e 's/^$/./' -e 's/^/ /' <<<"$URBACKUP_SOURCE_KEY"
  } | install -D -m 0644 /dev/stdin "$URBACKUP_SOURCE_FILE"
  printf '%s\n' "# Written by St0r: only urbackup-server may come from UrBackup's package source." \
    "Package: *" "Pin: release o=obs://build.opensuse.org/home:uroni/${suite}" "Pin-Priority: -1" "" \
    "Package: urbackup-server" "Pin: release o=obs://build.opensuse.org/home:uroni/${suite}" "Pin-Priority: 500" \
    | install -D -m 0644 /dev/stdin "$URBACKUP_PIN_FILE"
}

# add_urbackup_debian_source <suite>: write it and read its package list. Prints apt's output. When apt does not accept
# it or it has no urbackup-server, both files are removed again and this fails.
add_urbackup_debian_source() {
  local suite="$1" policy=""
  write_urbackup_debian_source "$suite"
  if apt-get update -q -o Dir::Etc::sourcelist="$URBACKUP_SOURCE_FILE" -o Dir::Etc::sourceparts=- \
       -o APT::Get::List-Cleanup=0 -o APT::Update::Error-Mode=any 2>&1; then
    policy=$(LC_ALL=C apt-cache policy urbackup-server 2>/dev/null) || policy=""
    if grep -qF "/repositories/home:/uroni/${suite}" <<<"$policy"; then return 0; fi
  fi
  rm -f -- "$URBACKUP_SOURCE_FILE" "$URBACKUP_PIN_FILE"
  return 1
}
# <<< UrBackup package source for Debian

# Self-signed certificate used until (or instead of) a Let's Encrypt one.
SELF_SIGNED_DIR=/etc/ssl/st0r

# make_self_signed_cert <dir>: writes <dir>/st0r.crt and <dir>/st0r.key (0600)
# for this host's names and addresses, unless they exist already.
make_self_signed_cert() {
    local dir="$1" host fqdn san ip cn err
    [ -s "$dir/st0r.crt" ] && [ -s "$dir/st0r.key" ] && return 0
    host=$(hostname -s 2>/dev/null || hostname)
    fqdn=$(hostname -f 2>/dev/null || echo "$host")
    san="DNS:$host,DNS:localhost,IP:127.0.0.1"
    [ "$fqdn" != "$host" ] && san="$san,DNS:$fqdn"
    for ip in $(hostname -I 2>/dev/null); do
        [[ "$ip" =~ ^[0-9.]+$ ]] && san="$san,IP:$ip"
    done
    # A certificate's CN is limited to 64 characters (cloud hosts' FQDNs can be longer);
    # browsers match the subjectAltName anyway, which carries the full name.
    cn="${host:0:64}"
    mkdir -p "$dir"
    chmod 755 "$dir"
    if ! err=$( umask 077
        openssl req -x509 -newkey rsa:3072 -sha256 -days 3650 -nodes \
            -keyout "$dir/st0r.key" -out "$dir/st0r.crt" \
            -subj "/CN=$cn/O=St0r self-signed" -addext "subjectAltName=$san" 2>&1 ); then
        echo "  ✗ Could not create the self-signed certificate:" >&2
        echo "$err" >&2
        rm -f "$dir/st0r.key" "$dir/st0r.crt"
        return 1
    fi
    chmod 600 "$dir/st0r.key"
    chmod 644 "$dir/st0r.crt"
}

# https_site <template> <cert> <key>: prints the St0r nginx site served over
# HTTPS, built from the plain-HTTP template so the two never drift apart: port
# 80 only redirects, port 443 serves everything the template does. No HSTS: with
# a self-signed certificate it would stop browsers from letting anyone past the
# certificate warning.
https_site() {
    local template="$1" cert="$2" key="$3"
    cat <<SITE
# St0r over HTTPS (generated by install.sh from $(basename "$template")).
# Plain HTTP only redirects. Replace the certificate with a trusted one with:
#   sudo ./install.sh --domain backup.example.com
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;
    return 301 https://\$host\$request_uri;
}

SITE
    sed -e "s|^\([[:space:]]*\)listen 80 default_server;|\1listen 443 ssl default_server;|" \
        -e "s|^\([[:space:]]*\)listen \[::\]:80 default_server;|\1listen [::]:443 ssl default_server;\n\1ssl_certificate $cert;\n\1ssl_certificate_key $key;\n\1ssl_protocols TLSv1.2 TLSv1.3;\n\1ssl_session_cache shared:st0r_ssl:10m;|" \
        "$template"
}

# proxy_site <template> <proxy>...: prints the St0r site for a server behind a
# TLS-terminating reverse proxy. Only the proxies (and this host) may connect,
# so the X-Forwarded-Proto they send can be believed; anything else is refused.
# The proxy's address is appended to X-Forwarded-For, and the backend trusts
# exactly the same list (ST0R_TRUSTED_PROXIES) to find the real client address.
proxy_site() {
    local template="$1"; shift
    local allow="" p
    for p in "$@"; do allow="${allow}\1allow $p;\n"; done
    cat <<SITE
# St0r behind a TLS-terminating reverse proxy (generated by install.sh from $(basename "$template")).
# Trusted proxies: $*
# Change them with: sudo ./install.sh --behind-proxy --trusted-proxy <address>
map \$http_x_forwarded_proto \$st0r_forwarded_proto {
    default http;
    https   https;
}

SITE
    # shellcheck disable=SC2016  # $scheme and $st0r_forwarded_proto are nginx variables, not shell ones
    sed -e "s|^\([[:space:]]*\)server_name _;|&\n\n\1# Only the trusted reverse proxies and this host may connect.\n${allow}\1allow 127.0.0.1;\n\1allow ::1;\n\1deny all;|" \
        -e 's|proxy_set_header X-Forwarded-Proto \$scheme;|proxy_set_header X-Forwarded-Proto $st0r_forwarded_proto;|' \
        "$template"
}

# dev_site <template>: plain HTTP for local development, reachable from this host only.
dev_site() {
    local template="$1"
    echo "# St0r development site (generated by install.sh --dev-http): plain HTTP, loopback only."
    echo "# Never use this for a real installation."
    sed -e "s|^\([[:space:]]*\)listen 80 default_server;|\1listen 127.0.0.1:80 default_server;|" \
        -e "s|^\([[:space:]]*\)listen \[::\]:80 default_server;|\1listen [::1]:80 default_server;|" \
        "$template"
}

valid_ipv4() {
    local IFS=. o; local -a a
    [[ "$1" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 1
    read -ra a <<< "$1"
    for o in "${a[@]}"; do [ "$((10#$o))" -le 255 ] || return 1; done
}

# valid_proxy_entry ADDR: an IPv4/IPv6 address or CIDR block.
valid_proxy_entry() {
    local addr="${1%%/*}" prefix=""
    [[ "$1" == */* ]] && prefix="${1#*/}"
    if valid_ipv4 "$addr"; then
        [ -z "$prefix" ] || { [[ "$prefix" =~ ^[0-9]{1,2}$ ]] && [ "$prefix" -le 32 ]; }
    elif [[ "$addr" =~ ^[0-9A-Fa-f:.]+$ ]] && [[ "$addr" == *:* ]]; then
        [ -z "$prefix" ] || { [[ "$prefix" =~ ^[0-9]{1,3}$ ]] && [ "$prefix" -le 128 ]; }
    else
        return 1
    fi
}

# validate_tls_cert <cert> <key> [ca] [name]: refuses certificates St0r must not
# be served with. Prints "Error: ..." and fails, or prints warnings and succeeds.
validate_tls_cert() {
    local cert="$1" key="$2" ca="${3:-}" name="${4:-}" start subject issuer
    if [ ! -r "$cert" ]; then echo "Error: certificate file '$cert' does not exist or is not readable"; return 1; fi
    if [ ! -r "$key" ]; then echo "Error: key file '$key' does not exist or is not readable"; return 1; fi
    if ! openssl x509 -in "$cert" -noout 2>/dev/null; then
        echo "Error: '$cert' is not a PEM certificate"; return 1
    fi
    if ! openssl pkey -in "$key" -noout -passin pass: 2>/dev/null; then
        echo "Error: '$key' is not a PEM private key, or it is encrypted (nginx needs it unencrypted)"; return 1
    fi
    if [ "$(openssl x509 -in "$cert" -noout -pubkey | openssl pkey -pubin -outform DER 2>/dev/null | sha256sum)" \
         != "$(openssl pkey -in "$key" -pubout -outform DER 2>/dev/null | sha256sum)" ]; then
        echo "Error: the key '$key' does not belong to the certificate '$cert'"; return 1
    fi
    start=$(date -d "$(openssl x509 -in "$cert" -noout -startdate | cut -d= -f2)" +%s 2>/dev/null || echo 0)
    if [ "$start" -gt "$(date +%s)" ]; then
        echo "Error: the certificate is not valid yet ($(openssl x509 -in "$cert" -noout -startdate | cut -d= -f2)). Check the clock."; return 1
    fi
    if ! openssl x509 -in "$cert" -noout -checkend 0 >/dev/null; then
        echo "Error: the certificate expired on $(openssl x509 -in "$cert" -noout -enddate | cut -d= -f2). Renew it first."; return 1
    fi
    if ! openssl x509 -in "$cert" -noout -checkend $((30 * 86400)) >/dev/null; then
        echo "  ⚠ The certificate expires within 30 days ($(openssl x509 -in "$cert" -noout -enddate | cut -d= -f2))."
    fi
    subject=$(openssl x509 -in "$cert" -noout -subject -nameopt RFC2253 | sed 's/^subject=//')
    issuer=$(openssl x509 -in "$cert" -noout -issuer -nameopt RFC2253 | sed 's/^issuer=//')
    if [ -n "$ca" ]; then
        if ! openssl x509 -in "$ca" -noout 2>/dev/null; then echo "Error: --ca '$ca' is not a PEM certificate"; return 1; fi
        if ! openssl verify -CAfile "$ca" -untrusted "$cert" "$cert" >/dev/null 2>&1; then
            echo "Error: the certificate does not chain to the CA in '$ca':"
            openssl verify -CAfile "$ca" -untrusted "$cert" "$cert" 2>&1 | sed 's/^/    /' | head -5
            return 1
        fi
    elif ! openssl verify -untrusted "$cert" "$cert" >/dev/null 2>&1; then
        if [ "$subject" = "$issuer" ]; then
            echo "  ⚠ The certificate is self-signed; it is used because you named it explicitly."
        else
            echo "Error: the certificate is issued by '$issuer', which this server does not trust."
            echo "  For an internal CA, add --ca <CA certificate file>; otherwise add the intermediate"
            echo "  certificates to '$cert' (certificate first, then intermediates)."
            return 1
        fi
    fi
    if [ -n "$name" ]; then
        local check=-checkhost
        valid_ipv4 "$name" || [[ "$name" == *:* ]] && check=-checkip
        if openssl x509 -in "$cert" -noout "$check" "$name" | grep -q 'does NOT match'; then
            echo "Error: the certificate does not cover '$name' (its names: $(openssl x509 -in "$cert" -noout -ext subjectAltName 2>/dev/null | tail -n +2 | tr -d ' '))"
            return 1
        fi
    fi
    return 0
}

# install_custom_cert <cert> <key> [ca]: copies them under $SELF_SIGNED_DIR.
install_custom_cert() {
    local cert="$1" key="$2" ca="${3:-}"
    mkdir -p "$SELF_SIGNED_DIR"; chmod 755 "$SELF_SIGNED_DIR"
    install -m 644 "$cert" "$SELF_SIGNED_DIR/custom.crt"
    ( umask 077; install -m 600 "$key" "$SELF_SIGNED_DIR/custom.key" )
    if [ -n "$ca" ]; then install -m 644 "$ca" "$SELF_SIGNED_DIR/ca.pem"; fi
}

# set_env_var <file> <key> <value> / unset_env_var <file> <key>: edit .env in
# place (same inode, owner and mode); refuses a symlink.
set_env_var() {
    local file="$1" key="$2" value="$3" tmp
    if [ -L "$file" ]; then echo "  ✗ $file is a symlink; not editing it" >&2; return 1; fi
    tmp=$(mktemp)
    awk -v k="$key" -v v="$value" 'index($0, k "=") == 1 { if (!done) print k "=" v; done = 1; next } { print } END { if (!done) print k "=" v }' "$file" > "$tmp"
    cat "$tmp" > "$file"; rm -f "$tmp"
}
unset_env_var() {
    local file="$1" key="$2" tmp
    if [ -L "$file" ]; then echo "  ✗ $file is a symlink; not editing it" >&2; return 1; fi
    tmp=$(mktemp)
    awk -v k="$key" 'index($0, k "=") != 1' "$file" > "$tmp"
    cat "$tmp" > "$file"; rm -f "$tmp"
}

# transport_choice: which transport this run configures, from the options.
#   letsencrypt | custom | proxy | dev | self-signed (explicit) | default (none given)
transport_choice() {
    if [ "$ST0R_DEV_HTTP" = true ]; then echo dev
    elif [ "$ST0R_BEHIND_PROXY" = true ]; then echo proxy
    elif [ -n "$ST0R_CERT" ]; then echo custom
    elif [ -n "$ST0R_DOMAIN" ]; then echo letsencrypt
    elif [ "$ST0R_SELF_SIGNED" = true ]; then echo self-signed
    else echo default
    fi
}

# transport_env_lines <choice> <public-url>: the .env settings for a transport.
transport_env_lines() {
    case "$1" in
        dev)   printf '%s\n' "ST0R_TRANSPORT=https" "ST0R_DEV_HTTP=true" "NODE_ENV=development" "BIND_HOST=127.0.0.1" ;;
        proxy) printf '%s\n' "ST0R_TRANSPORT=proxy" "ST0R_TRUSTED_PROXIES=$ST0R_TRUSTED_PROXIES" "BIND_HOST=127.0.0.1" ;;
        *)     printf '%s\n' "ST0R_TRANSPORT=https" "BIND_HOST=127.0.0.1" ;;
    esac
    [ -n "$2" ] && echo "ST0R_PUBLIC_URL=$2"
    if [ "$1" = custom ] && [ -n "$ST0R_CA" ]; then echo "NODE_EXTRA_CA_CERTS=$SELF_SIGNED_DIR/ca.pem"; fi
    return 0
}

# write_transport_site <choice> <template> <site>: the nginx site for a transport
# (letsencrypt starts from the plain template; Certbot adds TLS afterwards).
write_transport_site() {
    local choice="$1" template="$2" site="$3" name="_"
    case "$choice" in
        dev)   dev_site "$template" > "$site" ;;
        proxy) local -a proxies; IFS=, read -ra proxies <<< "$ST0R_TRUSTED_PROXIES"; proxy_site "$template" "${proxies[@]}" > "$site" ;;
        custom)
            https_site "$template" "$SELF_SIGNED_DIR/custom.crt" "$SELF_SIGNED_DIR/custom.key" > "$site"
            [ -n "$ST0R_DOMAIN" ] && name="$ST0R_DOMAIN"
            sed -i -E "s/^([[:space:]]*server_name[[:space:]]+)_;/\1${name};/" "$site" ;;
        letsencrypt) cp "$template" "$site" ;;
        *)
            make_self_signed_cert "$SELF_SIGNED_DIR" || return 1
            https_site "$template" "$SELF_SIGNED_DIR/st0r.crt" "$SELF_SIGNED_DIR/st0r.key" > "$site" ;;
    esac
}

# configure_transport <choice> <template> <site>: writes the nginx site for the
# chosen transport. An existing site is kept when no transport option was given
# (Certbot or an admin may have edited it); otherwise it is backed up first.
configure_transport() {
    local choice="$1" template="$2" site="$3"
    if [ -e "$site" ] && { [ "$choice" = default ] || [ "$choice" = letsencrypt ]; }; then
        install_nginx_site "$template" "$site"
        return 0
    fi
    if [ -e "$site" ]; then
        cp -p "$site" "$site.bak-$(date +%Y%m%d%H%M%S)"
        echo "  ✓ Previous nginx site saved as $site.bak-*"
    fi
    if [ "$choice" = custom ]; then install_custom_cert "$ST0R_CERT" "$ST0R_KEY" "$ST0R_CA"; fi
    write_transport_site "$choice" "$template" "$site" || return 1
    case "$choice" in
        dev)    echo "  ✓ nginx site: plain HTTP for development, 127.0.0.1 only" ;;
        proxy)  echo "  ✓ nginx site: behind a TLS proxy; only $ST0R_TRUSTED_PROXIES (and this host) may connect" ;;
        custom) echo "  ✓ nginx site: HTTPS with your certificate; HTTP redirects" ;;
        letsencrypt) echo "  ✓ nginx site installed; Certbot adds the certificate next" ;;
        *)      echo "  ✓ nginx site: HTTPS with a self-signed certificate; HTTP redirects" ;;
    esac
}

# transport_public_url <choice>: the https:// address St0r is reached at, if known.
transport_public_url() {
    if [ -n "$ST0R_PUBLIC_URL" ]; then echo "$ST0R_PUBLIC_URL"
    elif [ -n "$ST0R_DOMAIN" ] && [ "$1" != dev ]; then echo "https://$ST0R_DOMAIN"
    fi
}

# apply_transport_env <env-file> <choice>: records the transport in an existing
# .env and removes settings that contradict it (the legacy plain-HTTP allowance
# among them). Does nothing when no transport option was given.
apply_transport_env() {
    local file="$1" choice="$2" line
    [ "$choice" = default ] && return 0
    [ -f "$file" ] || return 0
    while IFS= read -r line; do
        [ -n "$line" ] && set_env_var "$file" "${line%%=*}" "${line#*=}"
    done < <(transport_env_lines "$choice" "$(transport_public_url "$choice")")
    unset_env_var "$file" ST0R_ALLOW_INSECURE_HTTP
    if [ "$choice" != dev ]; then
        unset_env_var "$file" ST0R_DEV_HTTP
        set_env_var "$file" NODE_ENV production
    fi
    [ "$choice" != proxy ] && unset_env_var "$file" ST0R_TRUSTED_PROXIES
    if [ "$choice" != custom ] || [ -z "$ST0R_CA" ]; then
        if grep -qx "NODE_EXTRA_CA_CERTS=$SELF_SIGNED_DIR/ca.pem" "$file"; then unset_env_var "$file" NODE_EXTRA_CA_CERTS; fi
    fi
    if grep -qx 'COOKIE_SECURE=false' "$file" && [ "$choice" != dev ]; then set_env_var "$file" COOKIE_SECURE auto; fi
    return 0
}

valid_domain() {
    [[ "$1" =~ ^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$ ]]
}

ST0R_DOMAIN=""
ST0R_EMAIL=""
ST0R_CERT=""
ST0R_KEY=""
ST0R_CA=""
ST0R_PUBLIC_URL=""
ST0R_TRUSTED_PROXIES=""
ST0R_BEHIND_PROXY=false
ST0R_SELF_SIGNED=false
ST0R_DEV_HTTP=false
ST0R_NO_HTTPS=false   # kept for scripts that read it; same as ST0R_BEHIND_PROXY
parse_args() {
    local opt val
    while [ $# -gt 0 ]; do
        case "$1" in
            --domain|--email|--cert|--key|--ca|--trusted-proxy|--public-url)
                if [ $# -lt 2 ]; then echo "Error: $1 needs a value"; return 1; fi
                opt="$1"; val="$2"; shift 2 ;;
            --domain=*|--email=*|--cert=*|--key=*|--ca=*|--trusted-proxy=*|--public-url=*)
                opt="${1%%=*}"; val="${1#*=}"; shift ;;
            --behind-proxy|--no-https) ST0R_BEHIND_PROXY=true; ST0R_NO_HTTPS=true; shift; continue ;;
            --self-signed) ST0R_SELF_SIGNED=true; shift; continue ;;
            --dev-http)    ST0R_DEV_HTTP=true; shift; continue ;;
            -h|--help)  sed -n '/^# Usage:/,/^# ━/p' "${BASH_SOURCE[0]}" 2>/dev/null | sed 's/^# \{0,1\}//'; exit 0 ;;
            *) echo "Error: unknown option '$1' (see --help)"; return 1 ;;
        esac
        case "$opt" in
            --domain) ST0R_DOMAIN="$val" ;;
            --email)  ST0R_EMAIL="$val" ;;
            --cert)   ST0R_CERT="$val" ;;
            --key)    ST0R_KEY="$val" ;;
            --ca)     ST0R_CA="$val" ;;
            --public-url) ST0R_PUBLIC_URL="${val%/}" ;;
            --trusted-proxy) ST0R_TRUSTED_PROXIES="${ST0R_TRUSTED_PROXIES:+$ST0R_TRUSTED_PROXIES,}$val" ;;
        esac
    done
    ST0R_TRUSTED_PROXIES=$(echo "$ST0R_TRUSTED_PROXIES" | tr -s ' ,' ',' | sed 's/^,//; s/,$//')
    if [ -n "$ST0R_DOMAIN" ] && ! valid_domain "$ST0R_DOMAIN"; then
        echo "Error: --domain '$ST0R_DOMAIN' is not a valid DNS name"; return 1
    fi
    if [ -n "$ST0R_EMAIL" ] && ! [[ "$ST0R_EMAIL" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]; then
        echo "Error: --email '$ST0R_EMAIL' is not an email address"; return 1
    fi
    if [ -n "$ST0R_EMAIL" ] && { [ -z "$ST0R_DOMAIN" ] || [ -n "$ST0R_CERT" ]; }; then
        echo "Error: --email is only used with --domain (Let's Encrypt)"; return 1
    fi
    if { [ -n "$ST0R_CERT" ] && [ -z "$ST0R_KEY" ]; } || { [ -z "$ST0R_CERT" ] && [ -n "$ST0R_KEY" ]; }; then
        echo "Error: --cert and --key must be given together"; return 1
    fi
    if [ -n "$ST0R_CA" ] && [ -z "$ST0R_CERT" ]; then
        echo "Error: --ca is used with --cert and --key"; return 1
    fi
    local modes=0
    [ "$ST0R_BEHIND_PROXY" = true ] && modes=$((modes + 1))
    [ "$ST0R_DEV_HTTP" = true ] && modes=$((modes + 1))
    [ "$ST0R_SELF_SIGNED" = true ] && modes=$((modes + 1))
    { [ -n "$ST0R_CERT" ] || [ -n "$ST0R_DOMAIN" ]; } && modes=$((modes + 1))
    if [ "$modes" -gt 1 ]; then
        if [ "$ST0R_BEHIND_PROXY" = true ] && [ -n "$ST0R_DOMAIN" ] && [ "$ST0R_NO_HTTPS" = true ]; then
            echo "Error: --no-https/--behind-proxy and --domain cannot be used together"; return 1
        fi
        echo "Error: choose one of --domain/--cert, --self-signed, --behind-proxy, --dev-http (they cannot be used together)"; return 1
    fi
    if [ "$ST0R_BEHIND_PROXY" = true ] && [ -z "$ST0R_TRUSTED_PROXIES" ]; then
        echo "Error: --behind-proxy needs --trusted-proxy <address or CIDR> for the reverse proxy."
        echo "  Without it St0r would serve plain HTTP to anyone and could not tell a forwarded"
        echo "  HTTPS request from a spoofed one. Example:"
        echo "    sudo ./install.sh --behind-proxy --trusted-proxy 10.0.0.5 --public-url https://backup.example.com"
        return 1
    fi
    if [ -n "$ST0R_TRUSTED_PROXIES" ] && [ "$ST0R_BEHIND_PROXY" != true ]; then
        echo "Error: --trusted-proxy is used with --behind-proxy"; return 1
    fi
    local IFS=, p
    for p in $ST0R_TRUSTED_PROXIES; do
        if ! valid_proxy_entry "$p"; then echo "Error: --trusted-proxy '$p' is not an IP address or CIDR block"; return 1; fi
    done
    unset IFS
    if [ -n "$ST0R_PUBLIC_URL" ]; then
        if [ "$ST0R_DEV_HTTP" = true ]; then echo "Error: --public-url is not used with --dev-http"; return 1; fi
        local url_re='^https://(\[[0-9A-Fa-f:]+\]|[A-Za-z0-9.-]+)(:[0-9]{1,5})?$'
        if ! [[ "$ST0R_PUBLIC_URL" =~ $url_re ]]; then
            echo "Error: --public-url must be https://<name>[:port] (St0r is reached over HTTPS)"; return 1
        fi
    fi
}

# enable_https <domain> <email|"">: Certbot for the St0r nginx site.
enable_https() {
    local domain="$1" email="$2" site=/etc/nginx/sites-available/urbackup-gui
    local mail_args=(--register-unsafely-without-email)
    [ -n "$email" ] && mail_args=(--email "$email")
    apt-get install -y -qq certbot python3-certbot-nginx
    # Certbot picks the server block by server_name; the template has "_".
    if grep -Eq '^[[:space:]]*server_name[[:space:]]+_;' "$site"; then
        sed -i -E "s/^([[:space:]]*server_name[[:space:]]+)_;/\1${domain};/" "$site"
    fi
    nginx -t && systemctl reload nginx
    certbot --nginx -d "$domain" --non-interactive --agree-tos --redirect "${mail_args[@]}"
}

# Hand directories (only) under $1 to user $2. Directories cannot be
# hard-linked and -h changes a symlink rather than its target, so this cannot
# be steered at files outside the tree.
chown_dirs_to() {
    find "$1" -xdev -type d ! -user "$2" -exec chown -h "$2:$(id -gn "$2")" {} +
}

# Tests source this file with ST0R_INSTALLER_LIB=1 to get the functions above.
# shellcheck disable=SC2317  # exit is reached when the file is run instead of sourced
if [ "${ST0R_INSTALLER_LIB:-}" = 1 ]; then return 0 2>/dev/null || exit 0; fi

parse_args "$@" || exit 1
if [ "$(transport_choice)" = custom ]; then
    echo "Checking the certificate $ST0R_CERT..."
    validate_tls_cert "$ST0R_CERT" "$ST0R_KEY" "$ST0R_CA" "$ST0R_DOMAIN" || exit 1
    echo "  ✓ Certificate accepted"
fi

# Version
#
# Which St0r this run installs. It used to be a number typed in here, which
# stopped being bumped at 3.2.78 — so `curl ... | sudo bash` kept installing a
# March 2026 release long after newer ones were out, and wrote that number into
# version.json even when installing newer code from a checkout.
#
#  - Run from a checkout (backend/ and frontend/ beside this script): the
#    checkout's own VERSION file. That is the code that gets installed.
#  - Run on its own (curl | bash, or a downloaded install.sh): the latest
#    published GitHub release — the same one the in-app updater
#    (setup/auto-update.sh) installs.
#  - ST0R_INSTALL_VERSION=3.2.118 pins a release explicitly.
#  - If GitHub cannot be asked, FALLBACK_VERSION, with a warning. It is a
#    last resort, not the normal path, so it going stale is no longer silent.
FALLBACK_VERSION="3.2.133"
FALLBACK_DATE="2026-11-10"
RELEASES_API="https://api.github.com/repos/agit8or1/St0r/releases/latest"
SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"

# Prints "<version> <date>" for the latest published release, or nothing.
latest_release() {
    local json=""
    if command -v curl >/dev/null 2>&1; then
        json=$(curl -fsSL --max-time 20 -H "Accept: application/vnd.github+json" \
            -H "User-Agent: St0r-Installer" "$RELEASES_API" 2>/dev/null) || json=""
    elif command -v wget >/dev/null 2>&1; then
        json=$(wget -qO- --timeout=20 --header="Accept: application/vnd.github+json" \
            "$RELEASES_API" 2>/dev/null) || json=""
    fi
    local tag date
    tag=$(printf '%s' "$json" | tr -d '\n' | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"v\{0,1\}\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)".*/\1/p')
    date=$(printf '%s' "$json" | tr -d '\n' | sed -n 's/.*"published_at"[[:space:]]*:[[:space:]]*"\([0-9-]\{10\}\)T.*/\1/p')
    if [ -n "$tag" ]; then
        echo "$tag ${date:-unknown}"
    fi
}

INSTALL_SOURCE=""
if [ -n "${ST0R_INSTALL_VERSION:-}" ]; then
    if ! printf '%s' "$ST0R_INSTALL_VERSION" | grep -Eq '^v?[0-9]+\.[0-9]+\.[0-9]+$'; then
        echo "Error: ST0R_INSTALL_VERSION must look like 3.2.118 (got: $ST0R_INSTALL_VERSION)"
        exit 1
    fi
    INSTALLER_VERSION="${ST0R_INSTALL_VERSION#v}"
    INSTALLER_DATE="pinned"
    INSTALL_SOURCE="release v$INSTALLER_VERSION (pinned by ST0R_INSTALL_VERSION)"
elif [ -d "$SCRIPT_DIR/backend" ] && [ -d "$SCRIPT_DIR/frontend" ] && [ -f "$SCRIPT_DIR/VERSION" ]; then
    INSTALLER_VERSION=$(tr -d '[:space:]' < "$SCRIPT_DIR/VERSION")
    INSTALLER_DATE=$(sed -n 's/.*"releaseDate"[[:space:]]*:[[:space:]]*"\([0-9-]*\)".*/\1/p' "$SCRIPT_DIR/version.json" 2>/dev/null | head -1)
    INSTALLER_DATE="${INSTALLER_DATE:-unknown}"
    INSTALL_SOURCE="the checkout in $SCRIPT_DIR"
else
    LATEST=$(latest_release)
    if [ -n "$LATEST" ]; then
        INSTALLER_VERSION="${LATEST%% *}"
        INSTALLER_DATE="${LATEST#* }"
        INSTALL_SOURCE="the latest GitHub release"
    else
        INSTALLER_VERSION="$FALLBACK_VERSION"
        INSTALLER_DATE="$FALLBACK_DATE"
        INSTALL_SOURCE="the built-in fallback (GitHub could not be reached)"
        echo "Warning: could not read the latest release from GitHub; falling back to v$FALLBACK_VERSION."
        echo "         Newer releases may exist: https://github.com/agit8or1/St0r/releases"
        echo ""
    fi
fi

echo "============================================"
echo "St0r Universal Installer"
echo "Version: $INSTALLER_VERSION ($INSTALLER_DATE), from $INSTALL_SOURCE"
echo "============================================"
echo ""

# Check if running as root
if [ "$EUID" -ne 0 ]; then
   echo "Error: This script must be run as root"
   echo "Please run: sudo ./install.sh"
   exit 1
fi

# Who ran the installer (shown only: St0r itself runs as its own "st0r" account)
ACTUAL_USER="${SUDO_USER:-$USER}"
INSTALL_DIR="/opt/urbackup-gui"
VERSION_FILE="$INSTALL_DIR/version.json"

echo "Running as user: $ACTUAL_USER"
echo ""

# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
# STEP 1: Detect what's already installed
# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

echo "Checking current installation..."
echo ""

# Check UrBackup Server
URBACKUP_INSTALLED=false
URBACKUP_VERSION="Not installed"
if dpkg -l 2>/dev/null | grep -q "^ii.*urbackup-server"; then
    URBACKUP_INSTALLED=true
    URBACKUP_VERSION=$(dpkg -l | grep urbackup-server | awk '{print $3}')
fi

# Check St0r GUI
STOR_INSTALLED=false
STOR_VERSION="Not installed"
if [ -d "$INSTALL_DIR" ] && [ -f "/etc/systemd/system/urbackup-gui.service" ]; then
    STOR_INSTALLED=true
    if [ -f "$VERSION_FILE" ]; then
        STOR_VERSION=$(grep -o '"version"[[:space:]]*:[[:space:]]*"[^"]*"' "$VERSION_FILE" | grep -o '"[^"]*"$' | tr -d '"')
    else
        STOR_VERSION="Unknown"
    fi
fi

# Display current status
echo "Current Installation Status:"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "  UrBackup Server: $URBACKUP_VERSION"
echo "  St0r GUI:        $STOR_VERSION"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo ""

# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
# STEP 2: Ask what to install/upgrade
# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

INSTALL_URBACKUP=false
INSTALL_STOR=false

echo "What would you like to install?"
echo ""

# Ask about UrBackup Server
if [ "$URBACKUP_INSTALLED" = false ]; then
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo "UrBackup Server - NOT INSTALLED"
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo ""
    echo "UrBackup Server is the backup engine that:"
    echo "  • Manages client backups (file and image)"
    echo "  • Stores backup data"
    echo "  • Handles deduplication and compression"
    echo "  • Requires ~100MB disk space + backup storage"
    echo "  • Listens on ports 55413-55415"
    echo ""
    read -p "Install UrBackup Server? (Y/n): " -n 1 -r < /dev/tty
    echo ""
    if [[ ! $REPLY =~ ^[Nn]$ ]]; then
        INSTALL_URBACKUP=true
        echo "  ✓ Will install UrBackup Server 2.5.34"
    else
        echo "  ⊗ Skipping UrBackup Server installation"
    fi
    echo ""
else
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo "UrBackup Server - ALREADY INSTALLED ($URBACKUP_VERSION)"
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo ""

    # Check if service is running
    if systemctl is-active --quiet urbackupsrv; then
        echo "  ✓ Service is running"
    else
        echo "  ⚠ Service is not running"
        read -p "Start UrBackup Server service now? (Y/n): " -n 1 -r < /dev/tty
        echo ""
        if [[ ! $REPLY =~ ^[Nn]$ ]]; then
            systemctl start urbackupsrv 2>/dev/null || true
            if systemctl is-active --quiet urbackupsrv; then
                echo "  ✓ Service started successfully"
            else
                echo "  ✗ Failed to start service"
            fi
        fi
    fi
    echo ""
fi

# Ask about St0r GUI
if [ "$STOR_INSTALLED" = false ]; then
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo "St0r GUI - NOT INSTALLED"
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo ""
    echo "St0r is a modern web interface for UrBackup that provides:"
    echo "  • Real-time backup progress with ETA and transfer speed"
    echo "  • Client management dashboard"
    echo "  • Storage visualization"
    echo "  • Activity monitoring"
    echo "  • Requires: Nginx, MariaDB, Node.js"
    echo ""
    read -p "Install St0r GUI? (Y/n): " -n 1 -r < /dev/tty
    echo ""
    if [[ ! $REPLY =~ ^[Nn]$ ]]; then
        INSTALL_STOR=true
        echo "  ✓ Will install St0r GUI v$INSTALLER_VERSION"
    else
        echo "  ⊗ Skipping St0r GUI installation"
    fi
    echo ""
else
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo "St0r GUI - ALREADY INSTALLED ($STOR_VERSION)"
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo ""

    if [ "$STOR_VERSION" = "$INSTALLER_VERSION" ]; then
        echo "You have the latest version installed!"
        echo ""
        read -p "Reinstall/repair anyway? (y/N): " -n 1 -r < /dev/tty
        echo ""
        if [[ $REPLY =~ ^[Yy]$ ]]; then
            INSTALL_STOR=true
            echo "  ✓ Will reinstall St0r GUI v$INSTALLER_VERSION"
        else
            echo "  ⊗ Keeping current installation"
        fi
    else
        echo "Upgrade available: $STOR_VERSION → $INSTALLER_VERSION"
        echo ""
        echo "What's new: https://github.com/agit8or1/St0r/blob/main/CHANGELOG.md"
        echo ""
        read -p "Upgrade to v$INSTALLER_VERSION? (Y/n): " -n 1 -r < /dev/tty
        echo ""
        if [[ ! $REPLY =~ ^[Nn]$ ]]; then
            INSTALL_STOR=true
            echo "  ✓ Will upgrade to St0r GUI v$INSTALLER_VERSION"
        else
            echo "  ⊗ Keeping current version"
        fi
    fi
    echo ""
fi

# Check if anything to do
TRANSPORT_ONLY=false
if [ "$INSTALL_URBACKUP" = false ] && [ "$INSTALL_STOR" = false ] && [ -n "$ST0R_DOMAIN" ] && [ -z "$ST0R_CERT" ] && [ "$STOR_INSTALLED" = true ]; then
    echo "Only enabling HTTPS for $ST0R_DOMAIN."
    echo ""
elif [ "$INSTALL_URBACKUP" = false ] && [ "$INSTALL_STOR" = false ] && [ "$(transport_choice)" != default ] && [ "$STOR_INSTALLED" = true ]; then
    TRANSPORT_ONLY=true
    echo "Only reconfiguring how St0r is served ($(transport_choice))."
    echo ""
elif [ "$INSTALL_URBACKUP" = false ] && [ "$INSTALL_STOR" = false ]; then
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo "Nothing to install"
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo ""
    echo "Current installation is unchanged."
    echo "Run this script again to install or upgrade components."
    exit 0
fi

# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
# STEP 3: Final confirmation
# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "Installation Summary"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
if [ "$INSTALL_URBACKUP" = true ]; then
    echo "  ✓ Install UrBackup Server 2.5.34"
fi
if [ "$INSTALL_STOR" = true ]; then
    echo "  ✓ Install St0r GUI v$INSTALLER_VERSION"
fi
case "$(transport_choice)" in
    letsencrypt) echo "  ✓ Enable HTTPS for $ST0R_DOMAIN (Let's Encrypt via Certbot)" ;;
    custom)      echo "  ✓ Serve HTTPS with your certificate $ST0R_CERT" ;;
    self-signed) echo "  ✓ Serve HTTPS with a self-signed certificate" ;;
    proxy)       echo "  ✓ Serve behind the TLS proxy $ST0R_TRUSTED_PROXIES (only it may connect)" ;;
    dev)         echo "  ⚠ Development mode: plain HTTP on 127.0.0.1 only — not for real use" ;;
esac
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo ""
read -p "Proceed with installation? (Y/n): " -n 1 -r < /dev/tty
echo ""
if [[ $REPLY =~ ^[Nn]$ ]]; then
    echo ""
    echo "Installation cancelled by user."
    exit 0
fi

echo ""
echo "Starting installation..."
echo ""

# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
# STEP 4: Install UrBackup Server
# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

if [ "$INSTALL_URBACKUP" = true ]; then
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo "Installing UrBackup Server"
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo ""

    # Install via PPA (Ubuntu/Debian)
    echo "  Detecting system..."
    if [ -f /etc/os-release ]; then
        # shellcheck source=/dev/null  # the target system's file, not part of this repository
        . /etc/os-release
        OS=$ID
    else
        OS="unknown"
    fi

    if [ "$OS" = "ubuntu" ]; then
        echo "  Installing UrBackup Server from PPA (Ubuntu)..."

        # software-properties-common provides add-apt-repository (Ubuntu only)
        apt-get install -y -qq software-properties-common

        # Add UrBackup PPA and install
        add-apt-repository -y ppa:uroni/urbackup > /dev/null 2>&1
        apt-get update -qq
        DEBIAN_FRONTEND=noninteractive apt-get install -y -qq urbackup-server

    elif [ "$OS" = "debian" ]; then
        # UrBackup's signed package source, so that later updates come from there as well.
        if URBACKUP_SUITE=$(urbackup_debian_suite) && URBACKUP_SOURCE_OUT=$(add_urbackup_debian_source "$URBACKUP_SUITE"); then
            echo "  Installing UrBackup Server from UrBackup's package source ($URBACKUP_SUITE)..."
            DEBIAN_FRONTEND=noninteractive apt-get install -y -qq urbackup-server
        else
            [ -z "${URBACKUP_SOURCE_OUT:-}" ] || grep -E '^[EW]: ' <<<"$URBACKUP_SOURCE_OUT" | sed 's/^/    /' || true
            echo "  UrBackup's package source cannot be used here (it is for Debian 12 and 13)."
            echo "  Installing UrBackup's .deb file instead. St0r will tell you about new versions; you install them by hand."

            # Detect latest UrBackup version from GitHub releases; fall back to known stable
            URBACKUP_DEB_VER=$(curl -fsSL "https://api.github.com/repos/uroni/urbackup_backend/releases/latest" 2>/dev/null \
                | grep '"tag_name"' | cut -d'"' -f4 | sed 's/^v//' || echo "")
            [ -z "$URBACKUP_DEB_VER" ] && URBACKUP_DEB_VER="2.5.34"

            URBACKUP_ARCH=$(dpkg --print-architecture)
            URBACKUP_DEB_URL="https://hndl.urbackup.org/Server/${URBACKUP_DEB_VER}/urbackup-server_${URBACKUP_DEB_VER}_${URBACKUP_ARCH}.deb"
            echo "  Downloading urbackup-server ${URBACKUP_DEB_VER} (${URBACKUP_ARCH})..."

            URBACKUP_DEB_DIR=$(mktemp -d)
            if curl -fsSL "$URBACKUP_DEB_URL" -o "$URBACKUP_DEB_DIR/urbackup-server.deb"; then
                DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$URBACKUP_DEB_DIR/urbackup-server.deb"
                rm -rf "$URBACKUP_DEB_DIR"
            else
                echo "  ✗ Download failed: $URBACKUP_DEB_URL"
                echo "  Please install UrBackup Server manually: https://www.urbackup.org/download.html"
                exit 1
            fi
        fi

    else
        echo "  ✗ Unsupported distribution: $OS"
        echo ""
        echo "Please install UrBackup Server manually:"
        echo "  https://www.urbackup.org/download.html"
        exit 1
    fi

    # Verify installation (shared for Ubuntu and Debian paths)
    if dpkg -l 2>/dev/null | grep -q "^ii.*urbackup-server"; then
        echo "  ✓ UrBackup Server installed successfully"

        systemctl enable urbackupsrv 2>/dev/null || true
        systemctl start urbackupsrv 2>/dev/null || true

        if systemctl is-active --quiet urbackupsrv; then
            echo "  ✓ UrBackup Server service is running"
        else
            echo "  ⚠ Service may need manual start: systemctl start urbackupsrv"
        fi
    else
        echo "  ✗ Installation verification failed"
        echo "  Please install UrBackup Server manually: https://www.urbackup.org/download.html"
        exit 1
    fi

    echo ""
fi

# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
# STEP 5: Install St0r GUI
# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

if [ "$INSTALL_STOR" = true ]; then
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo "Installing St0r GUI"
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo ""

    # Update system
    echo "[1/9] Updating system packages..."
    apt-get update -qq

    # Install dependencies
    echo "[2/9] Installing system dependencies..."
    apt-get install -y -qq curl gnupg2 nginx mariadb-server rsync sqlite3 openssh-client nsis

    # Install Node.js 24, the current LTS line (supported until 2028-04-30). Every dependency must
    # support it (tests/node-version.test.mjs); setup/node-runtime.sh moves updated installs to it.
    NODE_MAJOR=24
    echo "[3/9] Installing Node.js ${NODE_MAJOR}..."
    if ! command -v node &> /dev/null || [ "$(node -v | cut -d'v' -f2 | cut -d'.' -f1)" -lt "$NODE_MAJOR" ]; then
        (
          setup_dir=$(mktemp -d /tmp/stor-nodesource.XXXXXXXXXX) || exit 1
          trap 'rm -rf -- "$setup_dir"' EXIT
          curl -q -fsS --proto '=https' --max-time 120 --output "$setup_dir/setup.sh" "https://raw.githubusercontent.com/nodesource/distributions/c6e581b0d24e5d043476ddb947d70e6fe10e83c9/scripts/deb/setup_${NODE_MAJOR}.x" || exit 1
          echo "6e3d580f5bd7ccf2aa1e8df8d35c60d78e873c3ff8beb282c9bebd914904ad72  $setup_dir/setup.sh" | sha256sum --check --status - || {
            echo "NodeSource setup checksum failed" >&2
            exit 1
          }
          bash "$setup_dir/setup.sh"
        ) || exit 1
        apt-get install -y -qq nodejs
    fi

    echo "  Node.js version: $(node --version)"
    echo "  npm version: $(npm --version)"

    # Stop services if upgrading
    if [ "$STOR_INSTALLED" = true ]; then
        echo "[4/9] Stopping services for upgrade..."
        systemctl stop urbackup-gui || true

        # backend/.env is never copied over (see below), so it needs no backup.

        # Backup database (root-only: it holds password hashes and secrets)
        echo "  Creating database backup..."
        DB_DUMP="/root/urbackup_gui_backup_$(date +%Y%m%d_%H%M%S).sql"
        ( umask 077; mysqldump -u root urbackup_gui > "$DB_DUMP" 2>/dev/null ) && echo "  ✓ Database backed up to $DB_DUMP" \
            || echo "  Warning: Could not backup database"
    else
        echo "[4/9] Creating installation directory..."
    fi

    # Copy/update application files.
    #
    # The install directory belongs to the service user, so root
    # does not write into it or trust anything in it: the source is staged in a
    # fresh root-owned directory and copied in AS the service user, and
    # everything root itself uses (schema, migrations, service unit, nginx
    # template, the updater) is taken from the staged source.
    IS_SOURCE_INSTALL=false
    STAGE=$(mktemp -d /tmp/stor-install-XXXXXX)
    trap 'rm -rf "$STAGE"' EXIT
    SRC_DIR="$STAGE/src"

    if [ -d "$SCRIPT_DIR/backend" ] && [ -d "$SCRIPT_DIR/frontend" ]; then
        # Local installation from source directory
        echo "  Using local source files from: $SCRIPT_DIR"
        rsync -a --exclude='.git' --exclude='node_modules' --exclude='backend/.env' \
            "$SCRIPT_DIR/" "$SRC_DIR/"
    else
        # Remote installation: the signed release asset, verified against the
        # key in this script, or nothing.
        echo "  Downloading signed release v${INSTALLER_VERSION} from GitHub..."
        if ! fetch_verified_release "$INSTALLER_VERSION" "$SRC_DIR"; then
            echo ""
            echo "Not installing. Alternative: clone, review and run locally:"
            echo "  git clone https://github.com/agit8or1/St0r.git"
            echo "  sudo ./St0r/install.sh"
            exit 1
        fi
        echo "  ✓ Release downloaded and verified"
    fi
    if [ ! -d "$SRC_DIR/backend" ]; then
        echo "ERROR: backend directory not found in the source"
        exit 1
    fi
    chmod -R a+rX,go-w "$SRC_DIR"
    chmod 0755 "$STAGE"

    # The service account. St0r runs as its own system user (st0r), with no
    # login and no sudo beyond the two root-owned commands in
    # /etc/sudoers.d/st0r-update. Installs that ran as the installing user are
    # moved over (the service is stopped above).
    # shellcheck source=setup/service-user.sh
    . "$SRC_DIR/setup/service-user.sh"
    CURRENT_SERVICE_USER=""
    if [ -f /etc/systemd/system/urbackup-gui.service ]; then
        CURRENT_SERVICE_USER=$(systemctl show urbackup-gui -p User --value 2>/dev/null || true)
    fi
    NODE_BIN=$(command -v node || echo /usr/bin/node)
    st0r_ensure_user
    if WHY=$(st0r_preflight "$ST0R_USER" "$NODE_BIN"); then
        SERVICE_USER="$ST0R_USER"
    elif [ -n "$CURRENT_SERVICE_USER" ]; then
        echo "  WARN: keeping service user ${CURRENT_SERVICE_USER}: ${WHY}"
        SERVICE_USER="$CURRENT_SERVICE_USER"
    else
        echo "ERROR: the ${ST0R_USER} service account cannot run St0r: ${WHY}"
        exit 1
    fi
    if [ -n "$CURRENT_SERVICE_USER" ] && [ "$CURRENT_SERVICE_USER" != "$SERVICE_USER" ]; then
        systemctl stop urbackup-gui 2>/dev/null || true
        st0r_migrate "$CURRENT_SERVICE_USER" "$SERVICE_USER"
    fi
    echo "  Service user: $SERVICE_USER"
    # Run a command as the service user, with its own HOME (npm's cache).
    as_svc() { sudo -u "$SERVICE_USER" -H "$@"; }

    # Fresh install: root creates the directory and hands it over. Upgrade:
    # earlier root-run updates left root-owned directories; hand those back.
    install -d -m 0755 "$INSTALL_DIR"
    chown "$SERVICE_USER:$(id -gn "$SERVICE_USER")" "$INSTALL_DIR"
    chown_dirs_to "$INSTALL_DIR" "$SERVICE_USER"
    as_svc rsync -a "$SRC_DIR/" "$INSTALL_DIR/"
    as_svc rm -f "$INSTALL_DIR/auto-update.sh"   # old location, unused

    # Check if this is a source install (has src/ directories)
    if [ -d "$INSTALL_DIR/backend/src" ]; then
        IS_SOURCE_INSTALL=true
    fi

    # Root-owned updater, its no-argument launcher, the release key and the
    # sudoers rule for the launcher (see setup/install-root-files.sh).
    bash "$SRC_DIR/setup/install-root-files.sh" "$SRC_DIR" "$SERVICE_USER"

    # Configure MariaDB
    echo "[5/9] Configuring MariaDB..."
    systemctl start mariadb
    systemctl enable mariadb

    # Configure database
    if [ "$STOR_INSTALLED" = false ]; then
        # Fresh install: generate a random DB password
        DB_PASS=$(openssl rand -hex 24)

        mysql -u root <<SQLEOF
CREATE DATABASE IF NOT EXISTS urbackup_gui CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS 'urbackup'@'localhost' IDENTIFIED BY '${DB_PASS}';
GRANT ALL PRIVILEGES ON urbackup_gui.* TO 'urbackup'@'localhost';
FLUSH PRIVILEGES;
SQLEOF

        # Run database schema
        echo "[6/9] Setting up database schema..."
        mysql -u root urbackup_gui < "$SRC_DIR/database/init/01_schema.sql"
        # Also run all migrations on fresh install (adds replication, managed mode, etc.)
        for mig in "$SRC_DIR"/database/migrations/*.sql; do
            echo "  Applying migration: $(basename "$mig")..."
            mysql -u root urbackup_gui < "$mig" 2>/dev/null || true
        done

        # Store generated password for .env creation below
        GENERATED_DB_PASS="$DB_PASS"
    else
        echo "[6/9] Running database migrations (upgrade mode)..."
        # Run any new migration files that exist
        for mig in "$SRC_DIR"/database/migrations/*.sql; do
            echo "  Applying migration: $(basename "$mig")..."
            mysql -u root urbackup_gui < "$mig" 2>/dev/null || true
        done
    fi

    # Install backend dependencies, as the service user, exactly as locked in
    # package-lock.json (npm ci) and without dependency install scripts. The one
    # native binary (sqlite3) is the official prebuilt, checked against the
    # SHA-256 pinned in setup/sqlite3-prebuilt.sha256 (install-sqlite3.sh).
    NPM_CI=(npm ci --ignore-scripts --no-audit --no-fund)
    echo "[7/9] Installing backend dependencies..."
    cd $INSTALL_DIR/backend
    as_svc rm -rf node_modules
    if [ "$IS_SOURCE_INSTALL" = true ]; then
        # Need devDependencies (typescript/tsc) to build from source
        as_svc "${NPM_CI[@]}" --include=dev --silent
        as_svc bash "$SRC_DIR/setup/install-sqlite3.sh" "$INSTALL_DIR/backend"
        echo "  Building backend from source..."
        as_svc npm run build
        # Remove dev deps from production install
        as_svc npm prune --omit=dev --ignore-scripts --silent
    else
        as_svc "${NPM_CI[@]}" --omit=dev --silent
        as_svc bash "$SRC_DIR/setup/install-sqlite3.sh" "$INSTALL_DIR/backend"
        echo "  ✓ Using pre-built backend files"
    fi

    # Install and build frontend
    if [ "$IS_SOURCE_INSTALL" = true ]; then
        echo "[8/9] Building frontend from source..."
        cd $INSTALL_DIR/frontend
        as_svc rm -rf node_modules
        as_svc "${NPM_CI[@]}" --include=dev --silent
        as_svc npm run build
        as_svc npm prune --omit=dev --ignore-scripts --silent
    else
        echo "[8/9] Frontend setup..."
        echo "  ✓ Using pre-built frontend files"
    fi

    # Configure nginx
    echo "[9/9] Configuring services..."
    if [ ! -e /etc/nginx/sites-available/urbackup-gui ]; then
        # First install: St0r becomes the default site.
        rm -f /etc/nginx/sites-enabled/default
    fi
    # HTTPS by default (self-signed without options, SEC-8/SEC-11). --domain starts
    # from the plain site and lets Certbot add its certificate (step 5b); --cert uses
    # yours; --behind-proxy admits only the trusted proxies; --dev-http is loopback only.
    configure_transport "$(transport_choice)" "$SRC_DIR/setup/nginx-site.conf" /etc/nginx/sites-available/urbackup-gui
    ln -sf /etc/nginx/sites-available/urbackup-gui /etc/nginx/sites-enabled/urbackup-gui

    # Ensure the service user is in the urbackup group (for SQLite write access)
    if id urbackup &>/dev/null; then
        usermod -a -G urbackup "$SERVICE_USER" 2>/dev/null || true
        # Make UrBackup database files group-writable
        chmod -f g+w /var/urbackup/backup_server.db \
                     /var/urbackup/backup_server.db-shm \
                     /var/urbackup/backup_server.db-wal \
                     /var/urbackup/backup_server_settings.db \
                     /var/urbackup/backup_server_settings.db-shm \
                     /var/urbackup/backup_server_settings.db-wal \
                     /var/urbackup 2>/dev/null || true
    fi

    # Create systemd service for backend
    # Substitute the service user and node path into the service file
    sed -e "s|^User=.*|User=${SERVICE_USER}|" \
        -e "s|ExecStart=/usr/bin/node|ExecStart=${NODE_BIN}|g" \
        "$SRC_DIR/setup/urbackup-gui.service" > /etc/systemd/system/urbackup-gui.service
    systemctl daemon-reload

    # Create .env file if it doesn't exist
    if [ ! -f "$INSTALL_DIR/backend/.env" ]; then
        # A kept plain-HTTP site (reinstall without a transport option) is left for
        # the backend to record as legacy on first start; anything else is HTTPS.
        if [ "$(transport_choice)" = default ] && ! grep -Eq 'listen[[:space:]].*443|st0r_forwarded_proto' /etc/nginx/sites-available/urbackup-gui 2>/dev/null; then
            NEW_TRANSPORT_ENV="# (not recorded: the existing nginx site serves plain HTTP)"
        else
            NEW_TRANSPORT_ENV=$(transport_env_lines "$(transport_choice)" "$(transport_public_url "$(transport_choice)")" | grep -v '^NODE_ENV=')
            if [ "$(transport_choice)" = dev ]; then NEW_TRANSPORT_ENV="$NEW_TRANSPORT_ENV"$'\n'"NODE_ENV=development"; fi
        fi
        # Use the generated DB password if this is a fresh install, otherwise prompt
        if [ -z "$GENERATED_DB_PASS" ]; then
            GENERATED_DB_PASS=$(openssl rand -hex 24)
        fi
        as_svc bash -c 'umask 027; cat > "$1"' _ "$INSTALL_DIR/backend/.env" <<EOF
NODE_ENV=production
PORT=3000
DB_HOST=localhost
DB_PORT=3306
DB_NAME=urbackup_gui
DB_USER=urbackup
DB_PASSWORD=${GENERATED_DB_PASS}
JWT_SECRET=$(openssl rand -hex 64)
APP_SECRET_KEY=$(openssl rand -hex 32)
URBACKUP_DB_PATH=/var/urbackup/backup_server.db
URBACKUP_API_URL=http://localhost:55414/x
URBACKUP_USERNAME=admin
URBACKUP_PASSWORD=
# Secure flag on the session cookie. Production always sets it; auto/true/false
# only matter in development mode.
COOKIE_SECURE=auto
# How St0r is reached (SEC-11; docs/installation.md#https-and-transport-security)
${NEW_TRANSPORT_ENV}
EOF
    else
        apply_transport_env "$INSTALL_DIR/backend/.env" "$(transport_choice)"
    fi

    # Start services
    echo ""
    echo "Starting services..."
    systemctl restart urbackup-gui
    systemctl enable urbackup-gui
    systemctl restart nginx
    systemctl enable nginx

    # Write version file — unless the installed tree already carries its own
    # version.json for this exact version, which has the changelog the About
    # page shows. Overwriting it used to record 3.2.78 over newer code.
    if ! grep -Eq "\"version\"[[:space:]]*:[[:space:]]*\"$INSTALLER_VERSION\"" "$VERSION_FILE" 2>/dev/null; then
        echo "{\"version\":\"$INSTALLER_VERSION\",\"date\":\"$INSTALLER_DATE\"}" \
            | as_svc bash -c 'cat > "$1.tmp" && mv -f "$1.tmp" "$1"' _ "$VERSION_FILE"
    fi

    echo ""
fi

# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
# STEP 5a: transport only (existing install: --self-signed, --cert, --behind-proxy, --dev-http)
# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

if [ "$TRANSPORT_ONLY" = true ]; then
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo "Reconfiguring transport: $(transport_choice)"
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    SITE=/etc/nginx/sites-available/urbackup-gui
    if ! command -v nginx >/dev/null; then
        echo "  ✗ nginx is not installed. St0r's HTTPS site is served by nginx: apt-get install nginx, then re-run."
        exit 1
    fi
    configure_transport "$(transport_choice)" "$SRC_DIR/setup/nginx-site.conf" "$SITE" || exit 1
    ln -sf "$SITE" /etc/nginx/sites-enabled/urbackup-gui
    if nginx -t && systemctl reload nginx; then
        apply_transport_env "$INSTALL_DIR/backend/.env" "$(transport_choice)"
        systemctl restart urbackup-gui
        echo "  ✓ Done. The previous site is kept as $SITE.bak-* if you need to go back."
    else
        echo "  ✗ nginx rejected the new site; restoring the previous one."
        # Backups are named .bak-YYYYmmddHHMMSS, so the last in glob order is the newest. (Their
        # modification time is the old site's, kept by cp -p, so ls -t could pick an older one.)
        latest_bak=""
        for bak in "$SITE".bak-*; do [ -e "$bak" ] && latest_bak="$bak"; done
        if [ -n "$latest_bak" ]; then cp -p "$latest_bak" "$SITE"; systemctl reload nginx || true; fi
        exit 1
    fi
    echo ""
fi

# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
# STEP 5b: HTTPS (--domain)
# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

HTTPS_RESULT=""
if [ "$(transport_choice)" = letsencrypt ]; then
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo "Enabling HTTPS for $ST0R_DOMAIN"
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    if [ ! -e /etc/nginx/sites-available/urbackup-gui ]; then
        echo "  ✗ No St0r nginx site found; install St0r first."
        HTTPS_RESULT=failed
    elif enable_https "$ST0R_DOMAIN" "$ST0R_EMAIL"; then
        HTTPS_RESULT=ok
        echo "  ✓ HTTPS enabled; HTTP now redirects to https://$ST0R_DOMAIN"
        if [ "$INSTALL_STOR" != true ]; then
            apply_transport_env "$INSTALL_DIR/backend/.env" letsencrypt
            systemctl restart urbackup-gui || true
        fi
    else
        HTTPS_RESULT=failed
        echo "  ✗ Certbot could not get a certificate. Check that $ST0R_DOMAIN resolves to this"
        echo "    server and that port 80 is reachable from the Internet, then run:"
        echo "      sudo certbot --nginx -d $ST0R_DOMAIN --redirect"
        # Never leave a new install on plain HTTP because Certbot failed: fall back
        # to the self-signed certificate (only if the site has no HTTPS yet).
        SITE=/etc/nginx/sites-available/urbackup-gui
        if [ -e "$SITE" ] && ! grep -Eq '^[[:space:]]*listen[[:space:]].*443' "$SITE"; then
            make_self_signed_cert "$SELF_SIGNED_DIR"
            cp "$SITE" "$SITE.http-only.bak"
            https_site "$SRC_DIR/setup/nginx-site.conf" "$SELF_SIGNED_DIR/st0r.crt" "$SELF_SIGNED_DIR/st0r.key" > "$SITE"
            if nginx -t && systemctl reload nginx; then
                HTTPS_RESULT=self-signed
                echo "  ✓ Serving HTTPS with a self-signed certificate until Certbot succeeds"
            else
                mv -f "$SITE.http-only.bak" "$SITE"
                systemctl reload nginx || true
            fi
        fi
    fi
    echo ""
fi

# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
# STEP 6: Installation Complete
# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

echo "============================================"
echo "Installation Complete!"
echo "============================================"
echo ""

if [ "$INSTALL_URBACKUP" = true ]; then
    URBACKUP_VERSION=$(dpkg -l | grep urbackup-server | awk '{print $3}')
    echo "✓ UrBackup Server $URBACKUP_VERSION"
    if systemctl is-active --quiet urbackupsrv; then
        echo "  Service: Running"
    else
        echo "  Service: Stopped (run: systemctl start urbackupsrv)"
    fi
    echo ""
fi

if [ "$INSTALL_STOR" = true ]; then
    echo "✓ St0r GUI v$INSTALLER_VERSION"
    if [ "$HTTPS_RESULT" = ok ]; then
        echo "  Access at: https://$ST0R_DOMAIN"
    elif grep -q "$SELF_SIGNED_DIR/st0r.crt" /etc/nginx/sites-available/urbackup-gui 2>/dev/null; then
        echo "  Access at: https://$(hostname -I | awk '{print $1}')"
        echo ""
        echo "  The certificate is self-signed, so your browser warns the first time."
        echo "  Its SHA-256 fingerprint, to compare with what the browser shows:"
        echo "    $(openssl x509 -in "$SELF_SIGNED_DIR/st0r.crt" -noout -fingerprint -sha256 2>/dev/null | cut -d= -f2)"
        echo "  For a trusted certificate, point a DNS name at this server and run:"
        echo "      curl -fsSL https://raw.githubusercontent.com/agit8or1/St0r/main/install.sh \\"
        echo "        | sudo bash -s -- --domain backup.example.com"
    elif grep -Eq '^[[:space:]]*listen[[:space:]].*443' /etc/nginx/sites-available/urbackup-gui 2>/dev/null; then
        echo "  Access at: https://<your domain> (the existing HTTPS configuration was kept)"
    elif grep -q 'st0r_forwarded_proto' /etc/nginx/sites-available/urbackup-gui 2>/dev/null; then
        echo "  Access at: ${ST0R_PUBLIC_URL:-https://<the name your reverse proxy serves>}"
        echo "  Behind your TLS proxy. Only $ST0R_TRUSTED_PROXIES may connect to port 80 here;"
        echo "  the proxy must send X-Forwarded-Proto: https and X-Forwarded-For."
    elif [ "$(transport_choice)" = dev ]; then
        echo "  Access at: http://127.0.0.1 (development mode, this host only)"
    else
        echo "  ⚠ The existing nginx site serves plain HTTP. St0r keeps working with a"
        echo "    warning (ST0R_ALLOW_INSECURE_HTTP=legacy) until you move it to HTTPS:"
        echo "      sudo ./install.sh --self-signed                      (no DNS name)"
        echo "      sudo ./install.sh --domain backup.example.com        (Let's Encrypt)"
        echo "      sudo ./install.sh --cert c.pem --key k.pem --ca ca.pem  (internal CA)"
        echo "      sudo ./install.sh --behind-proxy --trusted-proxy <proxy address>"
        echo "    See docs/installation.md#migrating-an-http-installation-to-https"
    fi
    echo ""
    # The backend generates this on first start and writes it 0600. Wait briefly,
    # since the service may still be starting.
    PW_FILE="$INSTALL_DIR/initial-admin-password.txt"
    for _ in 1 2 3 4 5 6 7 8 9 10; do
        [ -s "$PW_FILE" ] && break
        sleep 1
    done

    echo "  Sign in with:"
    echo "    Username: admin"
    if [ -s "$PW_FILE" ]; then
        echo "    Password: $(sudo -u "$(systemctl show urbackup-gui -p User --value)" cat "$PW_FILE")"
        echo ""
        echo "  This password was generated for this installation and saved to:"
        echo "    $PW_FILE"
        echo "  Delete that file once you have signed in."
    else
        echo "    Password: see 'journalctl -u urbackup-gui | grep -A3 \"First run\"'"
        echo ""
        echo "  The password is generated on first start and printed to the service log."
    fi
    echo ""
    echo "  ⚠ You must change this password at first login."
    echo ""
    echo "  ⚠ Enable 2FA for the admin account after login (Profile → Enable 2FA)"

    echo ""
    echo "Useful commands:"
    echo "  sudo systemctl status urbackup-gui  - Check backend status"
    echo "  sudo systemctl restart urbackup-gui - Restart backend"
    echo "  sudo journalctl -u urbackup-gui -f  - View backend logs"
fi

if [ "$INSTALL_URBACKUP" = true ]; then
    echo ""
    echo "UrBackup Server commands:"
    echo "  sudo systemctl status urbackupsrv    - Check server status"
    echo "  sudo systemctl restart urbackupsrv   - Restart server"
    echo "  sudo journalctl -u urbackupsrv -f    - View server logs"
fi

echo ""
