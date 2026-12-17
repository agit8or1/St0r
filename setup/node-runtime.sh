#!/bin/bash
# The Node.js major St0r runs on, and how an update moves an existing install to it.
# Sourced by setup/auto-update.sh (as root, from the verified release).
#
# ST0R_NODE_MAJOR is the release install.sh installs (its NODE_MAJOR; backend/tests/node-version.test.mjs
# keeps the two equal). ST0R_NODE_MIN is the oldest major St0r still runs on: an install below it
# cannot be updated, one between the two keeps working and is moved up when that is safe.
#
# The move is made only when the service's Node.js is the NodeSource package install.sh set up: the apt
# source is pointed at the new major and apt installs it, verified with the NodeSource key apt already
# trusts. No script is downloaded and run. Any other Node.js (nvm, a distribution package, a tarball) is
# left alone with a warning, since St0r cannot know what else depends on it.

ST0R_NODE_MAJOR=24
ST0R_NODE_MIN=22

# Overridable for tests only.
: "${ST0R_APT_SOURCES_DIR:=/etc/apt/sources.list.d}"
: "${ST0R_SYSTEM_NODE:=/usr/bin/node}"

st0r_node_major() {
  "$1" -v 2>/dev/null | sed -n 's/^v\([0-9][0-9]*\)\..*/\1/p'
}

# The NodeSource apt source file, if apt installs Node.js from NodeSource.
st0r_nodesource_file() {
  local f
  for f in "$ST0R_APT_SOURCES_DIR/nodesource.sources" "$ST0R_APT_SOURCES_DIR/nodesource.list"; do
    if [ -f "$f" ] && grep -Eq 'https://deb\.nodesource\.com/node_[0-9]+\.x' "$f"; then
      echo "$f"
      return 0
    fi
  done
  return 1
}

# st0r_node_upgrade <node binary the service runs>
# Prints what it does. Returns 1 only when that Node.js is too old to run this release (below
# ST0R_NODE_MIN) and could not be upgraded; otherwise 0, also when it was left as it is.
st0r_node_upgrade() {
  local node_bin="$1" major real file backup now
  major=$(st0r_node_major "$node_bin")
  if [ -z "$major" ]; then
    echo "WARN: cannot read the version of ${node_bin}"
    return 1
  fi
  if [ "$major" -ge "$ST0R_NODE_MAJOR" ]; then
    echo "Node.js ${major} at ${node_bin}"
    return 0
  fi

  real=$(readlink -f "$node_bin")
  file=""
  if [ "$real" = "$(readlink -f "$ST0R_SYSTEM_NODE")" ]; then
    file=$(st0r_nodesource_file) || file=""
  fi
  if [ -z "$file" ]; then
    echo "WARN: Node.js ${major} at ${node_bin} is not the NodeSource package St0r installs, so it is left as it is."
    echo "WARN: St0r recommends Node.js ${ST0R_NODE_MAJOR}; upgrade it yourself, or re-run install.sh."
    [ "$major" -ge "$ST0R_NODE_MIN" ]
    return
  fi

  echo "Upgrading Node.js ${major} to ${ST0R_NODE_MAJOR} (NodeSource, ${file})..."
  backup=$(mktemp)
  cp -p "$file" "$backup"
  sed -E -i "s#(https://deb\.nodesource\.com/node_)[0-9]+(\.x)#\1${ST0R_NODE_MAJOR}\2#g" "$file"
  if DEBIAN_FRONTEND=noninteractive apt-get update -qq \
     && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nodejs; then
    now=$(st0r_node_major "$node_bin")
    if [ "${now:-0}" -ge "$ST0R_NODE_MAJOR" ]; then
      rm -f "$backup"
      echo "Node.js upgraded to $("$node_bin" -v)"
      return 0
    fi
  fi
  # Put the apt source back so apt keeps following the major that is installed.
  cp -p "$backup" "$file"
  rm -f "$backup"
  DEBIAN_FRONTEND=noninteractive apt-get update -qq >/dev/null 2>&1 || true
  echo "WARN: could not upgrade Node.js; still on $("$node_bin" -v 2>/dev/null || echo "Node.js ${major}")."
  [ "$major" -ge "$ST0R_NODE_MIN" ]
}
