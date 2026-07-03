# Waloogle — Agent Orientation

> Read this before touching any file.

## Start here — read these files first

1. `CONTEXT.md` — current state, all key IDs, crawler stages, known gotchas, full deploy runbook
2. `contracts/Published.toml` — mainnet package ID and key object IDs
3. `crawler/crawl.js` — the main crawler (enumerate → SuiNS enrich → fetch → classify → upload)
4. `worker/src/index.js` — Cloudflare Worker (signs on-chain update, handles boost-ping, Builder callbacks)
5. `frontend/index.html` — the search SPA (reads WaloogleIndex on-chain, runs MiniSearch in browser)

## Architecture in one paragraph

The GitHub Actions crawler (private repo `thesuitabs/waloogle-crawler`; its repo root maps to this project's `crawler/` directory) runs every 2 days, queries Sui GraphQL for all Walrus Site objects, crawls named sites, classifies them into 10 categories, uploads `index.json` to Walrus, then POSTs the blob ID to the Cloudflare Worker (`waloogle-crawler.thesuit.workers.dev`). The Worker signs the `update_index()` Move call with the ops wallet private key (stored as `SUI_PRIVATE_KEY` secret) because the AdminCap is non-transferable. The frontend reads the current blob ID from the `WaloogleIndex` object on-chain, fetches the index JSON from a Walrus aggregator, and runs MiniSearch entirely in-browser with zero server dependency.

## Critical gotcha — `aooa-worker` directory exists here too

`crawler/aooa-worker/` contains a copy of the aOOa Telegram bot worker. This copy is for the GitHub Actions runner context. **Do not edit `crawler/aooa-worker/worker.js` directly.** The source-of-truth for the bot is `../aOOa/Code/telegram-mcp/aooa-worker/worker.js`. Make changes there and redeploy via `wrangler deploy` from that directory.

## Known gotchas

**`update_index` takes 4 args, not 3.** Signature: `(AdminCap, WaloogleIndex, blob_id: vector<u8>, site_count: u64)`. Pass blob ID as a `0x`-prefixed hex string. "Expected 4 args, found 3" means you forgot `site_count`.

**Walrus epoch limit is 52.** `WALRUS_STORE_EPOCHS` in `crawl.js` is set to 52 (mainnet max is 53 — one below to be safe). Do not increase it.

**Run crawl via `run-crawl.sh`, not `node crawl.js` directly.** `run-crawl.sh` does `cd "$(dirname "$0")"` first so relative paths (`output/index.json`, `output/state.json`) resolve correctly. Running `node crawl.js` from the wrong directory breaks file writes and the upload.

**Walrus HTTP publisher is unreachable from sandbox.** Always use the `walrus store <file> --epochs 52 --json` CLI. The CLI reads `~/.config/walrus/client_config.yaml` automatically.

**Non-SuiNS sites (~4,185) cannot be crawled.** They have no `wal.app` URL. `defaultNameRecord` was checked against all of them — 0 returned a domain. Object IDs are 64 hex chars, too long for DNS subdomain (max 63).

**Re-categorising requires `run-crawl.sh --force`.** Normal crawl caches categories for unchanged sites (by content hash). Pass `--force` to re-classify all sites.

**Category classifier uses word-boundary regex, not `includes()`.** Pattern: `\b{keyword}s?\b`. Do not revert to substring matching — it caused "platform" to match "form", polluting the forms category.

**MacOS launchd job is disabled.** `com.waloogle.crawler` was replaced by GitHub Actions on 2026-06-10. The plist was renamed `.disabled`. Do not re-enable it — it will conflict with the GH Actions runs.

**`kv.index_records:0` is not a failure.** The `/health` endpoint reports this as `kv.required_for_live_search:false`. The canonical index comes from the on-chain `WaloogleIndex` object's Walrus blob. KV is a legacy carry-forward cache only.

**Admin analytics modal is wallet-gated.** Only the absurdity wallet (`0xce4be...`) can see the admin modal on `boost.html`. Update `ADMIN_WALLETS` Set in the script block if the wallet changes.

**Sandbox network access is blocked.** `graphql.mainnet.sui.io` and Walrus aggregator domains are unreachable from the Claude sandbox. All Sui/Walrus CLI operations must run on Mac.

## What NOT to edit without Rob present

- `contracts/sources/waloogle.move` — the contract is live on mainnet; any change requires an upgrade transaction with the UpgradeCap and wallet signing.
- `worker/src/index.js` Worker secrets (`SUI_PRIVATE_KEY`, `CF_AUTH_TOKEN`, `GH_DISPATCH_TOKEN`) — the Worker signs on-chain transactions with the ops wallet; loss of `SUI_PRIVATE_KEY` means the Worker cannot update the index.
- `frontend/boost-manifest.json` — boost contract config; changing addresses here affects live payment flows.
- The ops wallet private key (alias `peaceful-corundum`) — this wallet pays gas and Walrus storage fees for all crawl runs.

## Current known issues / open TODOs

- **4,185 anonymous sites can't be crawled.** Requires a "quilt blob decoder" to read raw Walrus binary directly. Not built.
- **`--suins` flag disabled by default.** The SuiNS enrichment step confirmed 0 results for all anonymous sites on 2026-06-02; re-enable with `--suins` flag if the ecosystem changes.
- **No CI/CD for Worker deploys.** Worker changes require manual `wrangler deploy` from Mac.
- **Boost pricing is hardcoded in `boost.html`.** 1/10/15/30 SUI for 1/10/15/30 epochs. UI change requires frontend redeploy.
- **Builder companion blob storage** is best-effort (a failed companion never fails a paid publish). Monitor GH Actions logs for companion failures.

## How to deploy

### Trigger crawl (GitHub Actions — preferred):
```bash
gh workflow run crawl.yml -R thesuitabs/waloogle-crawler
```

### Manual crawl (Mac):
```bash
cd 'Waloogle/crawler' && bash run-crawl.sh
```

### Frontend (only when HTML/JS/assets change):
```bash
# 1. Prep bundled fallback
cd crawler && node scripts/prepare-deploy.js

# 2. Symlink (recreate after reboot)
ln -sfn '/Users/robcawleyturtle/Desktop/Current Projects/SUI projects/Waloogle/frontend' /tmp/waloogle_site

# 3. Deploy (use walrus-deploy Cowork skill, or run via osascript)
/opt/homebrew/bin/sui client switch --address 0xce4be8bcc98ee6a8ffdf3da5b7ae9d6ab14f77f112a9df81e966903c19b4295f && \
/usr/local/bin/site-builder update --epochs 10 /tmp/waloogle_site \
  0xd1acbdcc144e5407133ca3424018db7ef79f627957afd14399a3da9ef1835455
```

### Cloudflare Worker:
```bash
cd worker && wrangler deploy
```
