# Waloogle — Reference Doc

**Last updated:** 2026-06-20  
**Status:** Fully operational and **fully autonomous** (no Mac needed). **4,963 site objects enumerated** (latest health check 2026-06-20; last run reported 2026-06-19T10:24:15Z; on-chain epoch 1163). `/waloogle` search live in aOOa and all MantraRay bot channels. 10 categories. Current canonical blob `vZV6aNF5s1-ZO9EagLHMHH8eu9SWvkcixfkGuuCMC2M`.

**Health semantics (2026-06-20):** the Sui `WaloogleIndex` object's Walrus blob is the canonical index. `kv.index_records:0` is not a live-search failure; that KV row is only an optional legacy carry-forward cache. Worker `/health` now exposes `canonical_index`, `checks.index_available_for_search`, and `kv.required_for_live_search:false` to stop this looking degraded when on-chain is healthy.

**Autonomy pipeline (2026-06-10):**
- **Instant boosts:** frontend reads `BoostCreated` events live from Sui RPC on page load (`fetchLiveBoosts()` in index.html) and overlays them on the index — a paid boost ranks top within seconds, no crawl needed. boost.html redirects to `index.html?boosted=<siteId>` after tx (toast + cache-bust) and pings the worker.
- **Crawler runs on GitHub Actions:** private repo `thesuitabs/waloogle-crawler` (repo root = `crawler/` dir; push from Mac via `/tmp/waloogle_crawler`). Triggers: cron every 2 days 06:00 UTC, `repository_dispatch` type `boost-crawl`, manual `gh workflow run crawl.yml`. Runner installs sui+walrus, imports ops wallet, restores prev index from on-chain blob, crawls, stores blob to Walrus.
- **On-chain update:** AdminCap is **non-transferable**, so the runner sets `UPDATE_VIA_WORKER=1` and POSTs the blob ID to worker `POST /index/update` (bearer `CF_AUTH_TOKEN`) — the Worker signs `update_index` with its `SUI_PRIVATE_KEY` and records freshness in KV.
- **Boost → crawl:** worker `POST /boost-ping` (public, CORS) verifies a BoostCreated event in last 30 min on-chain, debounces 2h via KV, then fires GitHub `repository_dispatch` with `GH_DISPATCH_TOKEN` (fine-grained PAT, that repo only, Contents r/w).
- **Ops wallet:** `0xfcd1d9e834e340d478807437886442c7c1779a069f543c4945f583f5925a0576` (Mac keystore alias `peaceful-corundum`; GH secret `SUI_OPS_KEY`; also on Rob's phone). Pays walrus storage + gas. Low-float only — top up SUI/WAL in small amounts.
- **launchd job `com.waloogle.crawler` DISABLED 2026-06-10** (plist renamed `.disabled`) — replaced by GitHub Actions. Mac `run-crawl.sh` still works for manual local runs.

---

## What this project is

Waloogle is the first search engine for the Walrus decentralised web. It discovers every website hosted on the Walrus network, indexes its content, and serves instant in-browser search — with zero backend servers. The frontend is a static site hosted on Walrus itself. Boosts (paid site promotion) run via a Sui Move smart contract. Built by the Ancient Order of Absurdity (aOOa).

**Live URL:** https://waloogle.wal.app  
**SuiNS:** waloogle.sui  

---

## Key addresses and IDs

| What | Value |
|------|-------|
| CF Worker (health/manual trigger) | `https://waloogle-crawler.thesuit.workers.dev` |
| CF Worker auth token | Stored as Cloudflare Worker secret `CF_AUTH_TOKEN`; do not write token values in repo docs |
| CF KV namespace ID | `dcc1f141bf10437ea56caeca975230af` |
| GitHub crawler repo | `thesuitabs/waloogle-crawler` (private; secrets: SUI_OPS_KEY, WALOOGLE_AUTH_TOKEN) |
| Ops wallet (storage+gas) | `0xfcd1d9e834e340d478807437886442c7c1779a069f543c4945f583f5925a0576` |
| launchd job label | `com.waloogle.crawler` — **disabled 2026-06-10**, replaced by GitHub Actions |
| Crawl log | `/tmp/waloogle-crawl.log` |

| What | Value |
|------|-------|
| Site Object ID (Walrus) | `0xd1acbdcc144e5407133ca3424018db7ef79f627957afd14399a3da9ef1835455` |
| SuiNS object | `0x96c5a02253b35d35e7e568043db4092d93e2d0903af42155ae243af36c1eb537` |
| Wallet (absurdity) | `0xce4be8bcc98ee6a8ffdf3da5b7ae9d6ab14f77f112a9df81e966903c19b4295f` |
| Move Package (mainnet) | `0x5909888b4a96e7ff866abfb14b71c920c56589ec3147c7e2c27a4a952668df4f` |
| WaloogleIndex object | `0x3edf08ccba1ac0c8cb7700b3db20957ffb7cca97f3f5940ba95a42d7c3d3c990` |
| AdminCap object | `0x974561225dddb83d87c582b63d105da59d8ec0cc0be6ad1363d2b5295a04c689` |
| Upgrade capability | `0x4d1a9e0cac2f6404bed386b7146374d70e0fbc27bf1c62c8a4958e3f76d25006` |

---

## Architecture

The **crawler** (Node.js, now automated in GitHub Actions) queries Sui GraphQL for all Walrus Site objects, fetches named sites via `https://<name>.wal.app`, and produces `index.json`. The runner stores the index blob on Walrus, then the `waloogle-crawler` Worker signs the on-chain `update_index()` call because the AdminCap is non-transferable.

The **frontend** (static HTML/JS on Walrus) reads the blob ID from `WaloogleIndex` on-chain, fetches from a Walrus aggregator, and falls back to the bundled `index.json` if all aggregators fail. Search runs entirely in-browser with MiniSearch v7.

The **boost contract** lets site owners pay SUI to surface at the top of results; payments go to the absurdity wallet.

---

## Folder structure

```
Waloogle/
├── CONTEXT.md             ← this file (spec + current state + deploy guide)
│
├── contracts/
│   ├── sources/waloogle.move   ← WaloogleIndex, AdminCap, Boost, boost_site, update_index
│   ├── tests/waloogle_tests.move
│   ├── Move.toml / Move.testnet.toml
│   ├── Published.toml          ← Mainnet package/object IDs (source of truth)
│   ├── DEPLOY.md               ← Contract deploy runbook
│   └── parse-publish.js        ← Helper to extract IDs from publish output
│
├── crawler/
│   ├── crawl.js                ← Main crawler (Stage 3): enumerate → SuiNS enrich → fetch → classify → upload
│   ├── run-crawl.sh            ← Shell wrapper: cd to crawler dir, run crawl.js, log to /tmp
│   ├── package.json
│   ├── scripts/
│   │   ├── audit-frontend.js   ← Pre-deploy audit (checks index integrity)
│   │   ├── prepare-deploy.js   ← Copies index.json → frontend/ as bundled fallback
│   │   ├── inspect-index.js    ← Index inspection/stats
│   │   ├── test-search.js      ← Search correctness tests
│   │   └── _diagnostics/       ← Spike scripts (network, SuiNS, schema debugging)
│   └── output/
│       ├── index.json          ← Current index (176 named + 4,173 anonymous sites)
│       ├── state.json          ← Per-site content hashes for change detection
│       ├── last-blob-id.txt    ← Most recent Walrus blob ID
│       └── enumerate-result.json ← Raw GraphQL enumeration output
│
├── worker/
│   ├── wrangler.toml           ← CF Worker config
│   ├── src/index.js            ← Health endpoint + POST /crawl manual trigger
│   └── DEPLOY.md               ← Worker deploy guide
│
├── frontend/
│   ├── index.html              ← Homepage + search (all-in-one)
│   ├── boost.html              ← Boost UI (wallet connect + payment flow)
│   ├── about.html
│   ├── index.json              ← Bundled fallback copy of crawler output
│   ├── llms.txt / robots.txt / sitemap.xml
│   ├── sui-sdk.js              ← Bundled Sui SDK
│   ├── boost-manifest.json     ← Boost contract config for frontend
│   ├── ws-resources.json       ← Walrus site resource manifest
│   ├── DEPLOY-INSTRUCTIONS.md  ← Frontend deploy runbook
│   ├── badge/                  ← Per-site SVG badges
│   └── .well-known/agent.json  ← Agent discovery metadata
│
└── _archive/                   ← BUILD_PLAN.md, SPEC.md (historical)
```

---

## Current state (as of 2026-06-13)

### 2026-06-13 updates
- **Crawl run:** 4,944 site objects enumerated (722 named/crawlable + 4,222 anonymous), 209 new-or-updated; blob `yogrhYGch3hsg3_z4KfGuA_crP_zi7vS1HyzowAW4Eg`, on-chain epoch 1157. Trigger: `gh workflow run crawl.yml -R thesuitabs/waloogle-crawler`.
- **Agent-ready finding:** only **3 sites Walrus-wide expose `llms.txt`** (admin65, SealedMail, aOOa). The crawler records `has_llms` per site from a `${url}/llms.txt` fetch — this powers the agent-ready directory. Anonymous sites can't be checked (no wal.app URL).
- **Builder now auto-publishes `/llms.txt`** for every site → closes that gap (see Builder fulfilment below + `docs/plans/WALOOGLE_BUILDER_PLAN.md`).
- **Builder fulfilment now stores companion resources.** Publish PTB creates the Site with TWO resources (`/index.html` + `/llms.txt`, one approval). `/publish-ping` accepts optional `extra[]`, stores `publish:extra:<digest>` in KV, `/publish-content` returns it; GH `publish-store.mjs` stores each companion blob best-effort + verifies its blob id (a failed companion never fails the paid publish). Worker deployed ver `8ef0221a`; runner pushed (crawler commit `9755480`). Proven via zero-cost KV-seeded storage E2E.
- **build.html:** responsive template layouts (mobile-safe), sharper hero value-prop, local-preview fix (`src="builder-sdk.js"` relative — never revert to `/builder-sdk.js`, it 404s over file://). **Tooling:** `walrus blob-id <file>` computes a blob id offline (no spend) — use for KV-seeded E2Es.

### What's working
- **4,944 sites enumerated** (722 named + 4,222 anonymous); blob `yogrhYGch3hsg3_z4KfGuA_crP_zi7vS1HyzowAW4Eg` (crawl 2026-06-13). _(prev: 4,362 indexed, blob `XkCXYS1mRR…`, 2026-06-07.)_
- **~4,185 anonymous sites** — on-chain but no SuiNS name, shown in index with suiscan.xyz link
- In-browser full-text search with MiniSearch — instant results, zero server
- Frontend reads blob ID from `WaloogleIndex` on-chain → Walrus aggregator → bundled fallback
- **10 categories** incl. forms 📝 / tools 🛠️ / storage 🗄️ (added 2026-06-07). Classifier in `crawler/crawl.js` uses word-boundary regex w/ optional plural (`\b{kw}s?\b`) — never revert to substring `includes()` (matched "platform" as "form"). Generic `vault`/`blob`/`archive` keywords removed (Pokémon spam-farm vocabulary polluted defi). Chips auto-appear from CAT_COLORS/CAT_ICONS in `frontend/index.html`.
- **Re-categorize requires `run-crawl.sh --force`** — normal crawl caches categories for unchanged sites
- Boost contract live; 1 active boost in current index
- Admin analytics modal (absurdity wallet only) — revenue, boosts, index state, category breakdown
- Per-site SVG badges in `frontend/badge/`
- Crawler fully automated via GitHub Actions (`thesuitabs/waloogle-crawler`, every 2 days at 06:00 UTC + boost-triggered dispatch)
- `/waloogle <query>` live in `@ancientabsurdity` and all MantraRay-powered channels

### Known gotchas

**Walrus epoch limit is 52** — `WALRUS_STORE_EPOCHS` is set to 52 in `crawl.js` (mainnet max is 53).

**`update_index` takes 4 args** — `(AdminCap, WaloogleIndex, blob_id: vector<u8>, site_count: u64)`. Pass blob ID as `0x`-prefixed hex string. Fewer args → "Expected 4 args, found 3".

**Walrus HTTP publisher unreachable from sandbox** — always use `walrus store <file> --epochs 52 --json` CLI. The CLI reads `~/.config/walrus/client_config.yaml` automatically.

**Non-SuiNS sites (4,173) can't be crawled** — sites with no SuiNS name have no wal.app URL. `defaultNameRecord` was tested against all 4,173 on 2026-06-02 — 0 returned a domain. The only remaining path is a quilt blob decoder (reads raw Walrus binary directly). Object IDs are 64 hex chars — too long for DNS subdomains (max 63).

**Run crawl via `run-crawl.sh`, not `node crawl.js` directly** — `run-crawl.sh` does `cd "$(dirname "$0")"` so relative paths (`output/index.json`, `output/state.json`) resolve correctly. Running `node crawl.js` from the wrong directory breaks the file write and upload.

---

## Crawler stages

| Stage | What it added |
|-------|--------------|
| 1 | Basic enumerate → fetch → classify → write index.json |
| 2 | Content hashing for change detection — unchanged sites skipped on re-runs |
| 3 (2026-06-02) | SuiNS enrichment step (disabled by default after confirming 0 results); upload bug fix (`writeFileSync` imported from wrong module — `child_process` vs `fs`) |

Pass `--suins` to re-enable the SuiNS lookup if the ecosystem changes.

---

## Boost pricing

| Duration | SUI |
|----------|-----|
| 1 epoch (~2 days) | 1 SUI |
| 10 epochs (~20 days) | 10 SUI |
| 15 epochs (~1 month) | 15 SUI |
| 30 epochs (~2 months) | 30 SUI |

All payments → absurdity wallet. No token requirement — any site owner can boost.

---

## Deploy workflow

### Index update (automatic)
launchd runs `run-crawl.sh` daily at 06:00. Each run crawls, uploads to Walrus CLI, calls `update_index()` on-chain.

Manual trigger:
```bash
launchctl start com.waloogle.crawler
tail -f /tmp/waloogle-crawl.log
```

Or via CF Worker:
```bash
curl -X POST https://waloogle-crawler.thesuit.workers.dev/crawl \
  -H "Authorization: Bearer <CF_AUTH_TOKEN>"
```

If the crawl completes but the upload fails, upload manually and update on-chain:
```bash
# On Mac:
/usr/local/bin/walrus store 'Waloogle/crawler/output/index.json' --epochs 52 --json
# Then update on-chain (replace BLOB_HEX and SITE_COUNT):
/opt/homebrew/bin/sui client call \
  --package 0x5909888b4a96e7ff866abfb14b71c920c56589ec3147c7e2c27a4a952668df4f \
  --module waloogle --function update_index \
  --args 0x974561225dddb83d87c582b63d105da59d8ec0cc0be6ad1363d2b5295a04c689 \
         0x3edf08ccba1ac0c8cb7700b3db20957ffb7cca97f3f5940ba95a42d7c3d3c990 \
         BLOB_HEX SITE_COUNT --gas-budget 10000000
```

### Frontend redeploy (only when HTML/JS/assets change)
Use `deploy_family.sh --site waloogle` (handles QA, symlink, site-builder automatically).

Recreate symlink after reboot:
```bash
ln -sfn '/Users/robcawleyturtle/Desktop/Current Projects/SUI projects/Waloogle/frontend' /tmp/waloogle_site
```

**All scripts must run on Mac** — sandbox blocks `graphql.mainnet.sui.io` and Walrus aggregator domains.

---

## Technical notes

- **Sui GraphQL:** `https://graphql.mainnet.sui.io/graphql`
- **Walrus Site Move type:** `0x26eb7ee8688da02c5f671679524e379f0b837a12f1d1d799f255b7eea260ad27::site::Site`
- **Content fetch:** `https://<suins-name>.wal.app` — portal handles quilt extraction. Direct aggregator fetches return raw binary, not HTML.
- **MiniSearch:** v7 via CDN (`cdn.jsdelivr.net/npm/minisearch@7`)
- **Mac node:** `/opt/homebrew/bin/node`
- **Admin wallets:** add to `ADMIN_WALLETS` Set in `boost.html` script block
