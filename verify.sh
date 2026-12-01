#!/usr/bin/env bash
# z13gui-plus-gnome — rerunnable verification: unit tests, ESM syntax checks, build.
# Exit 0 = all executable checks green.
set -euo pipefail
cd "$(dirname "$0")"

echo "== unit tests =="
node --test tests/*.test.mjs 2>&1 | grep -E '^ℹ (tests|pass|fail|cancelled) '

echo "== ESM syntax checks (node --check) =="
for f in extension.js indicator.js widgets.js overview.js sleep.js \
         backend.js intents.js model.js socket.js framing.js; do
    node --check "$f"
    echo "  ok $f"
done

echo "== metadata.json =="
python3 -c "import json; json.load(open('metadata.json')); print('  ok metadata.json')"

echo "== build bundle =="
./build.sh >/dev/null
# Bundle must contain exactly the runtime files (no dev files, no upstream copy).
EXPECTED='ATTRIBUTION.md LICENSE backend.js extension.js framing.js indicator.js intents.js metadata.json model.js overview.js sleep.js socket.js stylesheet.css widgets.js assets/rog-black.png assets/rog-white.png'
# -Z1 lists directory entries too (assets/); files only for the comparison.
ACTUAL=$(unzip -Z1 "dist/z13gui-plus-gnome@cyb3rdudu.github.com.zip" | grep -v '/$' | sort)
if [ "$ACTUAL" != "$(echo "$EXPECTED" | tr ' ' '\n' | sort)" ]; then
    echo "bundle content mismatch:"; diff <(echo "$EXPECTED" | tr ' ' '\n' | sort) <(echo "$ACTUAL")
    exit 1
fi
echo "  bundle contains exactly the $(echo "$EXPECTED" | wc -w) runtime files"

echo "ALL CHECKS GREEN"
