#!/bin/bash
# Run this once from the Waloogle/ folder in Terminal to initialise the repo and push to GitHub.
# Prerequisites: git installed, gh CLI installed (brew install gh), gh auth login done.

set -e

REPO_NAME="waloogle"
ORG="thesuitabs"   # change to your username if pushing to personal account

echo "→ Initialising git repo..."
git init
git add .
git commit -m "Initial commit — Waloogle source (no secrets)"

echo "→ Creating public GitHub repo ${ORG}/${REPO_NAME}..."
gh repo create "${ORG}/${REPO_NAME}" \
  --public \
  --description "Waloogle — the search engine of the Walrus web. Crawler, Worker, frontend & Move contracts." \
  --source=. \
  --remote=origin \
  --push

echo ""
echo "✓ Done. Repo is live at: https://github.com/${ORG}/${REPO_NAME}"
