#!/bin/bash
# St0r privileged helper, installed root-owned as /usr/local/lib/st0r/st0r-helper.
#
# The panel runs as an unprivileged service user. The only root access it has
# is this helper and the update launcher, through /etc/sudoers.d/st0r-update.
# Each action below is a fixed operation; every argument is validated here, by
# root, and nothing is read from the St0r install directory. The caller is the
# service user (sudo sets SUDO_UID/SUDO_GID).
#
#   st0r-helper urbackup-server-update   upgrade the urbackup-server package (background unit,
#                                        which runs urbackup-server-update-run)
#   st0r-helper urbackup-server-update-run  the upgrade itself, in the foreground
#   st0r-helper urbackup-add-source      add UrBackup's signed package source (Debian 12 and 13)
#   st0r-helper os-update                apt-get upgrade (background unit)
#   st0r-helper reboot                   reboot the machine
#   st0r-helper urbackup-cleanup <n>     urbackupsrv cleanup -a <n>   (n: 5% / 500M / 20G / 1T)
#   st0r-helper urbackup-remove-unknown  urbackupsrv remove-unknown
#   st0r-helper delete-backup <dir>      remove one backup's directory, as the urbackup user
#   st0r-helper vhd-decompress <file> [tag]
#                                        decompress an image backup into a private
#                                        directory (/tmp/st0r-vhd-<tag> when a 10-character
#                                        tag is given, so the caller can record it first);
#                                        prints the path of the result
#   st0r-helper vhd-cleanup <dir>        remove a directory made by vhd-decompress
#   st0r-helper journal <lines>          the St0r service's own journal, as JSON lines
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 022

die() { echo "st0r-helper: $*" >&2; exit 2; }
nargs() { [ "$#" -eq "$EXPECT" ] || die "$ACTION takes ${EXPECT} argument(s)"; }

URBACKUP_SETTINGS_DB=/var/urbackup/backup_server_settings.db

# UrBackup's storage folder, as UrBackup itself records it. Read as the urbackup
# user (the settings database is writable by that group), never parsed as root.
backup_folder() {
  local bf=""
  if [ -r "$URBACKUP_SETTINGS_DB" ] && command -v sqlite3 >/dev/null; then
    bf=$(runuser -u urbackup -- sqlite3 -readonly "$URBACKUP_SETTINGS_DB" \
      "SELECT value FROM settings WHERE key='backupfolder' AND clientid=0 LIMIT 1" 2>/dev/null | head -1) || bf=""
  fi
  if [ -z "$bf" ]; then
    for f in /var/urbackup/backupfolder /etc/urbackup/backupfolder; do
      [ -r "$f" ] && { bf=$(head -1 "$f"); break; }
    done
  fi
  [ -n "$bf" ] || die "cannot determine the UrBackup storage folder"
  local real
  real=$(realpath -e -- "$bf" 2>/dev/null) || die "storage folder $bf does not exist"
  case "$real" in
    /|/bin|/boot|/dev|/etc|/home|/lib|/lib64|/opt|/proc|/root|/run|/sbin|/sys|/tmp|/usr|/var) die "refusing storage folder $real" ;;
  esac
  printf '%s\n' "$real"
}

# Resolve $1 and require it to be at least <storage>/<client>/<entry>.
inside_storage() {
  local path="$1" bf real
  [[ "$path" = /* ]] || die "path must be absolute"
  [ ! -L "$path" ] || die "refusing a symlink: $path"
  bf=$(backup_folder)
  real=$(realpath -e -- "$path" 2>/dev/null) || die "not found: $path"
  case "$real" in
    "$bf"/*/*) ;;
    *) die "refusing $real: not a backup inside $bf" ;;
  esac
  case "/${real#"$bf"/}/" in
    */../*|*/./*) die "refusing $real" ;;
  esac
  printf '%s\n' "$real"
}

# This helper's own path, for units that run one of its actions.
SELF=$(readlink -f -- "${BASH_SOURCE[0]}")

# Run a fixed command line as a transient unit, so it outlives the panel being
# restarted. Its log starts empty, so a previous run's result is never re-read.
# Never pass a shell script (bash -c '...') here: systemd-run substitutes $VAR and
# ${VAR} in the command line with its own, empty, environment before bash sees it.
# That turned the UrBackup update script into a syntax error every night. Run an
# action of this helper instead.
start_unit() {
  local unit="$1" log="$2"; shift 2
  if systemctl is-active --quiet "$unit"; then
    echo "already running"
    return 0
  fi
  systemctl reset-failed "${unit}.service" 2>/dev/null || true
  rm -f -- "$log"
  install -m 0644 /dev/null "$log"
  systemd-run --unit="$unit" --description="St0r: ${unit}" \
    --property="StandardOutput=append:${log}" \
    --property="StandardError=append:${log}" \
    "$@"
}

urbackup_version() { dpkg-query -W -f='${Version}' urbackup-server 2>/dev/null || true; }

# Whether apt knows anywhere to get urbackup-server from, besides the installed copy (/var/lib/dpkg/status).
# Without a source "apt-get install --only-upgrade" succeeds and changes nothing, whatever has been released.
urbackup_has_source() {
  local policy
  policy=$(LC_ALL=C apt-cache policy urbackup-server 2>/dev/null) || return 1
  grep -qE '^ +-?[0-9]+ [a-z][a-z0-9+.-]*:' <<<"$policy"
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

# Give a server that installed UrBackup's .deb file by hand its package source, so that updates reach it.
urbackup_add_source() {
  local suite out
  [ -n "$(urbackup_version)" ] || die "urbackup-server is not installed"
  if urbackup_has_source; then echo "SUCCESS: apt already has a package source for urbackup-server"; return 0; fi
  suite=$(urbackup_debian_suite) || die "UrBackup's package source is for Debian 12 and 13 only"
  out=$(add_urbackup_debian_source "$suite") || die "UrBackup's package source could not be added: $(grep -E '^[EW]: ' <<<"$out" | head -1 | cut -c1-300 || true)"
  echo "SUCCESS: added UrBackup's package source ($suite)"
}

# Keep the source St0r wrote current: the key in this helper, and the Debian version after an upgrade of the system.
# A source that was removed or switched off stays that way.
urbackup_refresh_source() {
  local suite
  [ -f "$URBACKUP_SOURCE_FILE" ] && ! grep -qiE '^Enabled:[[:space:]]*(no|false|0)' "$URBACKUP_SOURCE_FILE" || return 0
  suite=$(urbackup_debian_suite) || return 0
  write_urbackup_debian_source "$suite"
}

# Upgrade the urbackup-server package. Prints one SUCCESS: or FAILED: line last,
# which the panel waits for.
urbackup_server_update_run() {
  export DEBIAN_FRONTEND=noninteractive
  local before after
  before=$(urbackup_version)
  echo "Installed: ${before:-none}"
  urbackup_refresh_source
  if ! apt-get update -q 2>&1 || ! apt-get install -y --only-upgrade urbackup-server 2>&1; then
    echo "FAILED: UrBackup server update failed"; return 1
  fi
  after=$(urbackup_version)
  # Restart only when the package changed: a restart drops client sessions
  # and interrupts running backups for nothing.
  if [ "$before" = "$after" ] && ! urbackup_has_source; then
    # St0r recognises this line (urbackupAutoUpdate.ts) and compares with UrBackup's latest release.
    echo "FAILED: no package source for urbackup-server on this server, so apt cannot update it (installed: ${after:-none})"; return 1
  elif [ "$before" = "$after" ]; then
    echo "SUCCESS: UrBackup server is up to date ($after)"
  elif systemctl restart urbackupsrv; then
    echo "SUCCESS: UrBackup server updated from $before to $after and restarted"
  else
    echo "FAILED: UrBackup server updated to $after but did not restart"; return 1
  fi
}

main() {
  [ "$(id -u)" -eq 0 ] || die "must be run as root (through sudo)"
  [ "$#" -ge 1 ] || die "usage: st0r-helper <action> [argument]"
  ACTION="$1"; shift
  # Arguments are single values: no newlines or other control characters.
  local a
  for a in "$@"; do
    [[ "$a" != *[[:cntrl:]]* ]] || die "invalid argument"
  done

case "$ACTION" in
  urbackup-server-update)
    EXPECT=0 nargs "$@"
    start_unit urbackup-server-pkg-update /var/log/urbackup-server-update.log \
      "$SELF" urbackup-server-update-run
    ;;

  urbackup-server-update-run)
    EXPECT=0 nargs "$@"
    urbackup_server_update_run
    ;;

  urbackup-add-source)
    EXPECT=0 nargs "$@"
    urbackup_add_source
    ;;

  os-update)
    EXPECT=0 nargs "$@"
    start_unit stor-local-os-update /var/log/stor-os-update.log \
      /bin/bash -c 'export DEBIAN_FRONTEND=noninteractive; apt-get update -q 2>&1 && apt-get upgrade -y 2>&1 && echo "SUCCESS: OS packages updated" || echo "FAILED: OS update failed"'
    ;;

  reboot)
    EXPECT=0 nargs "$@"
    exec systemctl reboot
    ;;

  urbackup-cleanup)
    EXPECT=1 nargs "$@"
    [[ "$1" =~ ^[0-9]{1,4}(%|M|G|T)$ ]] || die "amount must look like 5%, 500M, 20G or 1T"
    exec urbackupsrv cleanup -u urbackup -a "$1"
    ;;

  urbackup-remove-unknown)
    EXPECT=0 nargs "$@"
    exec urbackupsrv remove-unknown -u urbackup
    ;;

  delete-backup)
    EXPECT=1 nargs "$@"
    target=$(inside_storage "$1")
    [ -d "$target" ] || die "not a directory: $target"
    # As the urbackup user, who owns the backups: rm does not follow symlinks,
    # and --one-file-system keeps it off anything mounted inside.
    exec runuser -u urbackup -- rm -rf --one-file-system -- "$target"
    ;;

  vhd-decompress)
    [ "$#" -eq 1 ] || [ "$#" -eq 2 ] || die "$ACTION takes 1 or 2 arguments"
    [ "$#" -eq 1 ] || [[ "$2" =~ ^[A-Za-z0-9]{10}$ ]] || die "tag must be 10 letters or digits"
    src=$(inside_storage "$1")
    [[ "$src" = *.vhdz ]] || die "not a compressed image: $src"
    [ -f "$src" ] || die "not a file: $src"
    caller_gid="${SUDO_GID:-}"
    [[ "$caller_gid" =~ ^[0-9]+$ ]] && [ "$caller_gid" -ne 0 ] || die "must be called through sudo by the service user"
    # Private to urbackup while it is written: the service user (which is in the
    # urbackup group) cannot swap anything in it. Then read-only to the caller.
    if [ "$#" -eq 2 ]; then
      work="/tmp/st0r-vhd-$2"
      # mkdir never follows or reuses an existing entry: a taken name fails here.
      mkdir -m 0700 -- "$work" || die "$work already exists"
    else
      work=$(mktemp -d /tmp/st0r-vhd-XXXXXXXXXX)
    fi
    chown urbackup:urbackup "$work"
    chmod 0700 "$work"
    name=$(basename -- "$src")
    out="$work/$name"
    if ! runuser -u urbackup -- cp --no-preserve=all -- "$src" "$out" \
       || ! urbackupsrv decompress-file -f "$out" >&2 \
       || [ ! -f "$out" ] || [ -L "$out" ]; then
      rm -rf --one-file-system -- "$work"
      die "decompressing $src failed"
    fi
    chown -h "urbackup:${caller_gid}" "$out"
    chmod 0640 "$out"
    chgrp "$caller_gid" "$work"
    chmod 0750 "$work"
    printf '%s\n' "$out"
    ;;

  vhd-cleanup)
    EXPECT=1 nargs "$@"
    [[ "$1" =~ ^/tmp/st0r-vhd-[A-Za-z0-9]{10}$ ]] || die "not a vhd-decompress directory: $1"
    [ -e "$1" ] || exit 0
    [ -d "$1" ] && [ ! -L "$1" ] || die "not a directory: $1"
    [ "$(stat -c %U -- "$1")" = urbackup ] || die "not a vhd-decompress directory: $1"
    exec rm -rf --one-file-system -- "$1"
    ;;

  journal)
    EXPECT=1 nargs "$@"
    [[ "$1" =~ ^[0-9]{1,4}$ ]] && [ "$1" -ge 1 ] && [ "$1" -le 1000 ] || die "lines must be 1-1000"
    exec journalctl -u urbackup-gui.service -n "$1" --no-pager -o json
    ;;

  *)
    die "unknown action: $ACTION"
    ;;
esac
}

# Sourcing this file (tests) defines the checks without running anything.
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
