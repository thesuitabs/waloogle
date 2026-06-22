#!/bin/bash
# Rebuild frontend/builder-sdk.js from builder/ sources.
# deps: npm i @mysten/sui @mysten/walrus @mysten/suins esbuild
set -e
cd "$(dirname "$0")"
npx esbuild builder-entry.js --bundle --format=iife --global-name=BuilderSDK --minify \
  --outfile=../frontend/builder-sdk.js \
  --define:process.env.NODE_ENV=\"production\" \
  --conditions=browser --external:*.wasm
echo "✓ ../frontend/builder-sdk.js"
