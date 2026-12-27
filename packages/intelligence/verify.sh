#!/usr/bin/env bash
# Rehearse a package merge in a private, disposable copy. Never regenerate
# the parent repository's lockfile or write builds to a sibling workspace.
set -euo pipefail
cd "$(dirname "$0")"
lane="$PWD"
repo=$(git rev-parse --show-toplevel)
case "${1:-base}" in
  base) base=91bbaf8ad6358547bbdf9aff52ae29d5db322593 ;;
  integrated) base=ab01d9dba992fb85fadc8137a87e1da2c8164101 ;;
  *) echo 'Use verify.sh [base|integrated]' >&2; exit 2 ;;
esac
git -C "$repo" cat-file -e "$base^{commit}"
mkdir -p .local
stage=$(mktemp -d "$lane/.local/verify.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
export npm_config_cache="${npm_config_cache:-$lane/.local/npm-cache}"
printf 'Rehearsal with Core %s on Node %s\n' "$base" "$(node --version)"
git -C "$repo" archive "$base" | tar -x -C "$stage"
cd "$stage"
npm ci --ignore-scripts --no-audit --no-fund
if [[ ${1:-base} == integrated ]]; then
  npm run build --workspace=@merlin/evidence-runtime
else
  npm run build --workspace=@merlin/intent
fi
mkdir packages/intelligence
cp -R "$lane"/{src,test,demo.mjs,package.json,tsconfig.json} packages/intelligence/
cd packages/intelligence
npm run typecheck --workspaces=false
npm test --workspaces=false
npm run demo --workspaces=false
if [[ ${1:-base} == integrated ]]; then
  npm run test:voice --workspaces=false
  npm run test:browser --workspaces=false
fi
