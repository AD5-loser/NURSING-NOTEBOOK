#!/usr/bin/env bash
# One command for the whole pipeline.
#   ./build.sh path/to/Master_Database.csv   -> refresh papers, then regenerate SEO files
#   ./build.sh                               -> only regenerate SEO files from current data.js
# Optional: SITE_URL=https://your-domain ./build.sh
set -euo pipefail
cd "$(dirname "$0")"
if [ "${1:-}" != "" ]; then python3 tools/build_data.py "$1"; fi
python3 tools/build_pages.py
