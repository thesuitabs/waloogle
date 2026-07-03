# Waloogle

Waloogle is the first search engine for the Walrus decentralised web. It discovers every website hosted on the Walrus network, indexes its content, and serves instant in-browser full-text search — with zero backend servers. The frontend is a static site hosted on Walrus itself. Site owners can pay SUI to boost their site to the top of results via a Sui Move smart contract. Built by the Ancient Order Of Absurdity (aOOa). The `/waloogle <query>` command runs live in the aOOa Telegram channel and every MantraRay-powered community bot.

**Status:** Fully operational. Crawl is automated via GitHub Actions (private repo `thesuitabs/waloogle-crawler`). ~4,963 sites enumerated. 10 search categories.

## Live URLs

- Search engine: https://waloogle.wal.app
- SuiNS: waloogle.sui
- Crawler Worker (health/trigger): https://waloogle-crawler.thesuit.workers.dev/health

## Key technical components

**Frontend** (`frontend/`) — Static HTML/JS site on Walrus. All search runs in-browser with MiniSearch v7. On page load, reads the current blob ID from the `WaloogleIndex` Sui object, fetches the index JSON from a Walrus aggregator, and falls back to the bundled `frontend/index.json` if all aggregators fail. `boost.html` handles the paid boost flow. No build step — deploy directly to Walrus.

**Crawler** (`crawler/`) — Node.js. Queries Sui GraphQL for all Walrus Site objects, fetches named sites via `<name>.wal.app`, classifies into 10 categories, uploads `index.json` to Walrus, then POSTs the new blob ID to the Worker which signs the on-chain `update_index()` call. Now runs fully automated in GitHub Actions every 2 days at 06:00 UTC; also triggered by boost events. `run-crawl.sh` is the Mac manual fallback.

**Cloudflare Worker** (`worker/`) — Deployed as `waloogle-crawler.thesuit.workers.dev`. Signs `update_index()` on-chain using its `SUI_PRIVATE_KEY` secret (required because the AdminCap is non-transferable). Also handles boost-ping debouncing, Builder publish/edit/claim callbacks, and KV freshness tracking.

**Move contracts** (`contracts/`) — Single module `waloogle.move` on Sui mainnet. Structs: `WaloogleIndex`, `AdminCap`, `Boost`. Entry points: `boost_site`, `update_index`.

**Builder** (`builder/`) — Walrus Builder: lets users publish sites to Walrus from the browser. Relevant to Waloogle because Builder auto-publishes an `/llms.txt` for every site it creates.

## Deployed IDs (mainnet)

| Object | ID |
|--------|----|
| Package | `0x5909888b4a96e7ff866abfb14b71c920c56589ec3147c7e2c27a4a952668df4f` |
| WaloogleIndex | `0x3edf08ccba1ac0c8cb7700b3db20957ffb7cca97f3f5940ba95a42d7c3d3c990` |
| AdminCap | `0x974561225dddb83d87c582b63d105da59d8ec0cc0be6ad1363d2b5295a04c689` |
| UpgradeCap | `0x4d1a9e0cac2f6404bed386b7146374d70e0fbc27bf1c62c8a4958e3f76d25006` |
| Site Object (Walrus) | `0xd1acbdcc144e5407133ca3424018db7ef79f627957afd14399a3da9ef1835455` |
| SuiNS object | `0x96c5a02253b35d35e7e568043db4092d93e2d0903af42155ae243af36c1eb537` |
| Ops wallet (gas + storage) | `0xfcd1d9e834e340d478807437886442c7c1779a069f543c4945f583f5925a0576` |
| CF KV namespace | `dcc1f141bf10437ea56caeca975230af` |

Ops wallet alias: `peaceful-corundum` (Mac keystore). Also stored as `SUI_OPS_KEY` in the `thesuitabs/waloogle-crawler` GitHub repo secrets.

## How to deploy

### Index update (normal — GitHub Actions handles this automatically)

Manual trigger via GitHub CLI:
```bash
gh workflow run crawl.yml -R thesuitabs/waloogle-crawler
```

Or via Worker HTTP (requires auth token from Cloudflare Worker secrets):
```bash
curl -X POST https://waloogle-crawler.thesuit.workers.dev/crawl \
  -H "Authorization: Bearer <CF_AUTH_TOKEN>"
```

Manual Mac fallback:
```bash
cd 'Waloogle/crawler' && bash run-crawl.sh
tail -f /tmp/waloogle-crawl.log
```

If upload fails but crawl succeeded, upload manually and update on-chain:
```bash
/usr/local/bin/walrus store 'Waloogle/crawler/output/index.json' --epochs 52 --json
# Then call update_index (replace BLOB_HEX and SITE_COUNT):
/opt/homebrew/bin/sui client call \
  --package 0x5909888b4a96e7ff866abfb14b71c920c56589ec3147c7e2c27a4a952668df4f \
  --module waloogle --function update_index \
  --args 0x974561225dddb83d87c582b63d105da59d8ec0cc0be6ad1363d2b5295a04c689 \
         0x3edf08ccba1ac0c8cb7700b3db20957ffb7cca97f3f5940ba95a42d7c3d3c990 \
         BLOB_HEX SITE_COUNT --gas-budget 10000000
```

### Frontend redeploy (only when HTML/JS/assets change)

```bash
# Pre-deploy: copy latest index into frontend as bundled fallback
cd crawler && node scripts/prepare-deploy.js

# Create symlink (recreate after reboot)
ln -sfn '/Users/robcawleyturtle/Desktop/Current Projects/SUI projects/Waloogle/frontend' /tmp/waloogle_site

# Deploy (use walrus-deploy Cowork skill, or):
/opt/homebrew/bin/sui client switch --address 0xce4be8bcc98ee6a8ffdf3da5b7ae9d6ab14f77f112a9df81e966903c19b4295f && \
/usr/local/bin/site-builder update --epochs 10 /tmp/waloogle_site \
  0xd1acbdcc144e5407133ca3424018db7ef79f627957afd14399a3da9ef1835455
```

### Cloudflare Worker redeploy

```bash
cd worker && wrangler deploy
```

Required secret: `SUI_PRIVATE_KEY` (ops wallet bech32 key from `sui keytool export`). Also: `CF_AUTH_TOKEN`, `GH_DISPATCH_TOKEN`.
