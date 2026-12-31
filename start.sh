#!/usr/bin/env bash
# Build the SPA and serve API + static files on 0.0.0.0:$PORT (default 3000).
set -euo pipefail
cd "$(dirname "$0")"
export PORT="${PORT:-3000}"
npm run build
exec node server/index.js