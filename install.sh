#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
command -v node >/dev/null || { echo 'Install Node.js 22+ first.' >&2; exit 1; }
node -e 'if(Number(process.versions.node.split(".")[0])<22) process.exit(1)'
npm ci --ignore-scripts
printf '%s\n' 'Dependencies installed. No user configuration was changed.' 'Next: node bin/cac.cjs doctor' 'Read docs/deployment/DEPLOY_MACOS_CLASH_VERGE.md before deploying.'
