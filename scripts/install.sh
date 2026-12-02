#!/usr/bin/env bash
# Install the nalog CLI from the repository.
#
# Deliberately does NOT use `npm i -g github:...`: with npm 11 that exits 0,
# prints "added 1 package", and leaves a dangling symlink into a temporary
# git clone that npm deletes immediately (verified 2026-12-02).
#
# dist/ is committed, so no build, no TypeScript, and no npm are required.
set -euo pipefail

REPO="${NALOG_REPO:-https://github.com/GRinvest/nalog-miner-skill.git}"
DEST="${NALOG_DIR:-/opt/nalog-miner-skill}"
BIN_DIR="${BIN_DIR:-/usr/local/bin}"

clone() { git clone --depth 1 "$REPO" "$DEST" >/dev/null 2>&1; }

if [ -d "$DEST/.git" ]; then
  git -C "$DEST" fetch --depth 1 origin main >/dev/null 2>&1 && git -C "$DEST" reset --hard origin/main >/dev/null
else
  if ! clone; then
    echo "clone failed, retrying once (transient DNS/network)" >&2
    sleep 2
    clone || { echo "clone failed again: check network or NALOG_REPO=$REPO" >&2; exit 1; }
  fi
fi

[ -f "$DEST/dist/src/cli.js" ] || { echo "dist/src/cli.js missing in $DEST" >&2; exit 1; }
chmod +x "$DEST/dist/src/cli.js"

# A dangling nalog earlier in PATH shadows a healthy install; remove those.
while IFS= read -r p; do
  [ -n "$p" ] || continue
  [ -e "$p" ] || { echo "removing dangling $p" >&2; rm -f "$p"; }
done < <(which -a nalog 2>/dev/null || true)

mkdir -p "$BIN_DIR"
ln -sfn "$DEST/dist/src/cli.js" "$BIN_DIR/nalog"

echo "installed: $BIN_DIR/nalog -> $DEST/dist/src/cli.js" >&2
"$BIN_DIR/nalog" version
