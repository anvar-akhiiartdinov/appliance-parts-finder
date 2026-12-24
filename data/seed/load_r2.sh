#!/usr/bin/env bash
# Upload data/synthetic/r2 (diagram HTML + hotspot files) into the demo bucket.
#
#   data/seed/load_r2.sh --local     # the bucket `wrangler dev` simulates
#   data/seed/load_r2.sh --remote    # the real appliance-parts-demo bucket
set -euo pipefail

MODE=${1:-}
if [[ "$MODE" != "--local" && "$MODE" != "--remote" ]]; then
  echo "usage: $0 --local | --remote" >&2
  exit 1
fi

BUCKET=appliance-parts-demo
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT/../worker"   # local mode persists under worker/.wrangler, where `wrangler dev` reads

objects() {
  find "$ROOT/synthetic/r2" -type f \( -name '*.html' -o -name '*.hotspots.json' \) -print0 | sort -z
}
total=$(objects | tr -cd '\0' | wc -c | tr -d ' ')

export WRANGLER_HIDE_BANNER=true   # it prints a notice per upload, which buries the counter
echo "uploading $total objects to $BUCKET ($MODE)"
count=0
while IFS= read -r -d '' f; do
  key=${f#"$ROOT/synthetic/r2/"}
  case "$f" in
    *.html) type="text/html; charset=utf-8" ;;
    *) type="application/json" ;;
  esac
  npx wrangler r2 object put "$BUCKET/$key" --file "$f" --content-type "$type" "$MODE" >/dev/null
  count=$((count + 1))
  if [[ -t 1 ]]; then printf '%s of %s\r' "$count" "$total"; fi   # a live counter, but not in logs
done < <(objects)

echo "uploaded $count objects to $BUCKET ($MODE)"
