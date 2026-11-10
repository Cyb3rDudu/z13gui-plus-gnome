#!/usr/bin/env bash
# Z13 Control NG — rerunnable verification: unit tests, ESM syntax checks, build.
# Exit 0 = all executable checks green.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== unit tests =="
node --test tests/*.test.mjs 2>&1 | grep -E '^ℹ (tests|pass|fail|cancelled) '

echo "== ESM syntax checks (node --check) =="
for f in ng/extension.js ng/indicator.js ng/widgets.js ng/overview.js ng/sleep.js \
         ng/backend.js ng/intents.js ng/model.js ng/socket.js ng/framing.js; do
    node --check "$f"
    echo "  ok $f"
done

echo "== metadata.json =="
python3 -c "import json; json.load(open('ng/metadata.json')); print('  ok metadata.json')"

echo "== build bundle =="
./ng/build.sh >/dev/null
# Bundle must contain exactly the runtime files (no dev files, no upstream copy).
EXPECTED='ATTRIBUTION.md backend.js extension.js framing.js indicator.js intents.js metadata.json model.js overview.js sleep.js socket.js stylesheet.css widgets.js assets/rog-black.png assets/rog-white.png'
# -Z1 lists directory entries too (assets/); files only for the comparison.
ACTUAL=$(unzip -Z1 "dist/z13gui-plus-gnome@aic0d3r.local.zip" | grep -v '/$' | sort)
if [ "$ACTUAL" != "$(echo "$EXPECTED" | tr ' ' '\n' | sort)" ]; then
    echo "bundle content mismatch:"; diff <(echo "$EXPECTED" | tr ' ' '\n' | sort) <(echo "$ACTUAL")
    exit 1
fi
echo "  bundle contains exactly the $(echo "$EXPECTED" | wc -w) runtime files"

echo "ALL CHECKS GREEN"
