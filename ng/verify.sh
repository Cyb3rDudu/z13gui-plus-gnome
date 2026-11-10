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
unzip -l "dist/z13ctl-ng@aic0d3r.local.zip" | tail -1

echo "ALL CHECKS GREEN"
