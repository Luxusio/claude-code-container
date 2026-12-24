# Runs hook.mjs next to this file: sh hook.sh <what> [<Node.js>]
# A session outlives updates of CCC and of Node.js. So if the given Node.js is gone, or none was given as in a container,
# this takes one of mise, where the version that the project chose may be too old, and then the one of PATH.
what=$1 given=${2-}
for node in "$given" "${MISE_DATA_DIR:-${HOME-}/.local/share/mise}"/installs/node/24/bin/node "${MISE_DATA_DIR:-${HOME-}/.local/share/mise}"/installs/node/2[2-9]/bin/node "$(command -v node)"; do
    [ -n "$node" ] && [ -x "$node" ] && exec "$node" "${0%/*}/hook.mjs" "$what"
done
echo "CCC found no Node.js for its hooks." >&2
exit 1
