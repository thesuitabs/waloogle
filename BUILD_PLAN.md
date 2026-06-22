# Waloogle — Staggered Local Build Plan

Each stage produces a working, testable artifact before the next stage begins.
No deployments until Stage 6. No domain registration until Stage 7.

---

## ✅ Stage 0 — COMPLETE (2026-05-30)

### Confirmed findings

**Environment:**
- Scripts must run on Mac via `osascript` — the Cowork sandbox blocks `graphql.mainnet.sui.io` and Walrus aggregator domains
- Mac node binary: `/opt/homebrew/bin/node`
- Run spike scripts: `cd crawler && /opt/homebrew/bin/node scripts/spike-enumerate.js`

**0A — Enumeration:**
- Walrus Site Move type: `0x26eb7ee8688da02c5f671679524e379f0b837a12f1d1d799f255b7eea260ad27::site::Site`
- `suix_queryObjects` NOT available on standard fullnode — must use Sui GraphQL
- GraphQL endpoint: `https://graphql.mainnet.sui.io/graphql`
- GraphQL object fields: `address`, `asMoveObject { contents { json } }`, `owner { ... on AddressOwner { address { address } } }`
- **4,877 Walrus sites** on mainnet; ~1,097 with meaningful names
- Full results in `crawler/output/enumerate-result.json`

**0B — Content fetch:**
- Blobs stored in Walrus "quilts" (packed binary, multiple resources per blob) — cannot be read as raw HTML
- Walrus aggregators (community) return 404 for uncached blobs
- **Working strategy: fetch via `https://<name>.wal.app`** — wal.app portal handles quilt extraction server-side
- `node-html-parser` correctly extracts title, meta description, h1, body text ✅
- `llms.txt` live on aOOa, SealedMail, MantraRay — use as authoritative description ✅
- **Open issue:** `https://wal.app/sites/<id>` serves SPA shell, not content — ~3,780 non-SuiNS sites not yet fetchable

**0C — MiniSearch:**
- MiniSearch v7 works in-browser via CDN
- Client-side FTS with boost, fuzzy, prefix — instant results ✅
- See `frontend/spike-search.html` for live demo

### Open issue carried into Stage 1
Non-SuiNS sites cannot be fetched via wal.app HTTP. Three options:
- (a) Query SuiNS registry to find domain for each object ID
- (b) Implement quilt blob decoder (complex)
- (c) **MVP: only index SuiNS-named sites** (still ~1,000+ sites — good enough to launch)

---

## Stage 0 — Original Spec (for reference)

**Goal:** Confirm the two core assumptions before writing a line of product code.

### 0A — Can we enumerate Walrus sites from Sui?

Write a single Node script:

```js
// scripts/spike-enumerate.js
const { SuiClient } = require("@mysten/sui/client");
const client = new SuiClient({ url: "https://fullnode.mainnet.sui.io:443" });

async function main() {
  // Query for objects of the Walrus Site type
  // Type: <walrus_site_package>::site::Site
  // Find the correct type string first via suiscan or docs
  const result = await client.queryObjects({
    query: { StructType: "<walrus_site_type_here>" },
    options: { showContent: true, showDisplay: true }
  });
  console.log(JSON.stringify(result.data.slice(0, 3), null, 2));
  console.log(`Total found: ${result.data.length}`);
}
main();
```

**Success:** Returns at least one object with a recognisable site name (e.g. "aOOa").  
**Output:** Confirmed Walrus Site Move type string — lock it in, it's used everywhere.

---

### 0B — Can we fetch and parse a site's content?

Pick one site object ID from 0A. Write a second script:

```js
// scripts/spike-fetch.js
// 1. Get dynamic fields of the site object (these are the resource paths + blob IDs)
// 2. Find the blob ID for /index.html
// 3. Fetch it: GET https://aggregator.walrus.space/v1/blobs/<blob_id>
// 4. Strip HTML, extract: title, meta description, body text
// 5. Check if /llms.txt exists; if so fetch and print it
console.log({ title, description, bodyText: bodyText.slice(0, 500), llmsTxt });
```

**Success:** Readable title + description extracted from a real Walrus site.  
**Output:** Confirmed aggregator URL format and dynamic field schema. Document both.

---

### 0C — Does MiniSearch work in-browser with sample data?

Create `scripts/spike-search.html` — a single HTML file, no server:

```html
<script src="https://cdn.jsdelivr.net/npm/minisearch@7/dist/umd/index.min.js"></script>
<script>
  const sampleIndex = [
    { id: "0x1", name: "aOOa", description: "meme artist accelerator on Sui", category: "entertainment" },
    { id: "0x2", name: "MantraRay", description: "telegram bots for sui communities", category: "infrastructure" },
    { id: "0x3", name: "SealedMail", description: "encrypted wallet messaging", category: "social" }
  ];
  const ms = new MiniSearch({ fields: ["name", "description"], storeFields: ["name", "description", "category"] });
  ms.addAll(sampleIndex);
  console.log(ms.search("telegram")); // should return MantraRay
  console.log(ms.search("encrypt"));  // should return SealedMail
</script>
```

Open in browser. Check console.

**Success:** Correct results returned for basic queries.  
**Decision point:** If all three pass, proceed. If any fail, resolve before continuing.

---

## Stage 1 — Crawler (local, runs manually)

**Goal:** A script that enumerates all Walrus sites, fetches their content, and writes a local `index.json`.

### Folder structure at this stage

```
Waloogle/
├── crawler/
│   ├── package.json
│   ├── crawl.js          ← main script
│   ├── fetch-site.js     ← fetches + extracts one site
│   ├── classify.js       ← keyword-based category classification
│   └── output/
│       └── index.json    ← generated output (gitignore this)
```

### crawl.js behaviour

1. Connect to Sui mainnet RPC
2. Query all Walrus Site objects (paginate through all results)
3. For each: fetch dynamic fields → get blob IDs for `/index.html`, `/llms.txt`
4. Call `fetch-site.js` to extract title, description, body text
5. Call `classify.js` to assign category
6. Build array of site records
7. Write to `output/index.json`
8. Print summary: X sites crawled, X skipped (unchanged), X failed

### fetch-site.js

- Fetches blob from Walrus aggregator
- Strips HTML (use `node-html-parser` or regex)
- Returns `{ title, description, bodyText, llmsTxt }`
- Handles 404 gracefully (site exists on chain but content unavailable)
- Timeout: 10s per fetch

### classify.js

Simple keyword matching — no AI at this stage:

```js
const CATEGORIES = {
  "defi": ["swap", "liquidity", "yield", "trading", "dex", "amm", "vault"],
  "gaming": ["game", "play", "quest", "nft", "collectible", "arcade"],
  "social": ["message", "chat", "community", "forum", "social"],
  "infrastructure": ["bot", "api", "tool", "builder", "sdk", "deploy"],
  "entertainment": ["meme", "absurd", "lore", "video", "art", "music"],
  "dao": ["governance", "vote", "proposal", "dao", "treasury"]
};
```

**Success criteria:**
- Runs to completion without crashing
- `output/index.json` contains all discoverable Walrus sites
- aOOa, MantraRay, SealedMail all present with correct titles and categories
- Run time under 5 minutes for the full ecosystem

---

## Stage 2 — Index + change detection

**Goal:** The crawler only re-fetches sites that have changed since last run. Output is stable and diffable.

### Changes to crawler

Add a `output/state.json` file alongside `index.json`:

```json
{
  "last_crawled": 1748000000,
  "site_blobs": {
    "0x<object_id>": "<last_seen_blob_id>"
  }
}
```

On each run:
- Load `state.json` if it exists
- For each site: compare current blob ID to stored blob ID
- If unchanged: carry forward existing index record, skip fetch
- If changed or new: fetch fresh content, update record
- Save updated `state.json` after run

**Success criteria:**
- Second run is significantly faster than first (most sites unchanged)
- Only new/changed sites are re-fetched
- `index.json` is deterministically ordered (sort by `object_id`)

---

## Stage 3 — Frontend (local, static file)

**Goal:** A working search UI that reads `index.json` from the local filesystem (or a `file://` path) and runs search in-browser.

### Folder structure at this stage

```
Waloogle/
├── crawler/  (from Stage 1–2)
└── frontend/
    ├── index.html        ← homepage + search
    ├── results.html      ← search results (or same page, JS-rendered)
    ├── browse.html       ← directory
    ├── about.html        ← about + attribution
    ├── js/
    │   ├── search.js     ← MiniSearch setup + query logic
    │   ├── render.js     ← result card rendering
    │   └── index-loader.js  ← fetches index.json, initialises MiniSearch
    └── css/
        └── style.css
```

### index-loader.js

At this stage, loads from a relative path:

```js
// Dev mode: load from local file
// Prod mode: fetch blob ID from WaloogleIndex Sui object, then fetch from Walrus
const INDEX_URL = "./index.json"; // swap this for Walrus blob URL in Stage 6
const response = await fetch(INDEX_URL);
const sites = await response.json();
```

### Design

- Single-column, centered, clean
- Search bar on homepage, results below (no page reload — JS renders results inline)
- Each result card: site name, URL, category badge, description snippet, "Boosted" tag if applicable
- Browse page: same cards, all sites, sorted by first_seen desc, category filter buttons
- Footer: "Built by the [Ancient Order of Absurdity](https://absurdity.wal.app)"
- No wallet connection yet (that's Stage 5)

### Test locally

```bash
cd frontend
python3 -m http.server 8080
# open http://localhost:8080
```

Copy `crawler/output/index.json` to `frontend/index.json` before testing.

**Success criteria:**
- Search for "telegram" returns MantraRay
- Search for "encrypt" returns SealedMail
- Browse page shows all indexed sites
- Loads in under 2 seconds on a slow connection simulation (Chrome DevTools → Slow 3G)
- Works with JavaScript disabled? No — that's fine, document it

---

## Stage 4 — Boost contract (local Move, testnet)

**Goal:** A deployable Sui Move contract that records boosts on-chain.

### Folder structure at this stage

```
Waloogle/
├── contracts/
│   ├── Move.toml
│   ├── Move.testnet.toml
│   └── sources/
│       └── waloogle.move
```

### waloogle.move — full contract

```move
module waloogle::waloogle;

use sui::coin::Coin;
use sui::event;
use sui::sui::SUI;
use sui::transfer;

// Minimum 1 SUI per epoch
const MIN_SUI_PER_EPOCH_MIST: u64 = 1_000_000_000;
const E_INSUFFICIENT_PAYMENT: u64 = 0;
const E_ZERO_EPOCHS: u64 = 1;

// Absurdity wallet — all boost payments go here
const ABSURDITY_WALLET: address = @0xce4be8bcc98ee6a8ffdf3da5b7ae9d6ab14f77f112a9df81e966903c19b4295f;

public struct WaloogleIndex has key {
    id: UID,
    index_blob_id: vector<u8>,    // current Walrus blob ID for the search index
    last_updated: u64,
}

public struct AdminCap has key { id: UID }

public struct Boost has key {
    id: UID,
    site_object_id: ID,
    owner: address,
    expires_epoch: u64,
    paid_mist: u64,
}

public struct BoostCreated has copy, drop {
    boost_id: ID,
    site_object_id: ID,
    owner: address,
    expires_epoch: u64,
}

public struct IndexUpdated has copy, drop {
    new_blob_id: vector<u8>,
    updated_at: u64,
}

fun init(ctx: &mut TxContext) {
    transfer::transfer(AdminCap { id: object::new(ctx) }, ctx.sender());
    transfer::share_object(WaloogleIndex {
        id: object::new(ctx),
        index_blob_id: vector::empty(),
        last_updated: 0,
    });
}

public entry fun boost_site(
    site_object_id: ID,
    epochs: u64,
    mut payment: Coin<SUI>,
    ctx: &mut TxContext
) {
    assert!(epochs > 0, E_ZERO_EPOCHS);
    let required = epochs * MIN_SUI_PER_EPOCH_MIST;
    assert!(payment.value() >= required, E_INSUFFICIENT_PAYMENT);

    // Take exact amount, return change
    let boost_payment = payment.split(required, ctx);
    transfer::public_transfer(boost_payment, ABSURDITY_WALLET);
    if (payment.value() > 0) {
        transfer::public_transfer(payment, ctx.sender());
    } else {
        payment.destroy_zero();
    };

    let expires_epoch = ctx.epoch() + epochs;
    let boost = Boost {
        id: object::new(ctx),
        site_object_id,
        owner: ctx.sender(),
        expires_epoch,
        paid_mist: required,
    };

    event::emit(BoostCreated {
        boost_id: object::id(&boost),
        site_object_id,
        owner: ctx.sender(),
        expires_epoch,
    });

    transfer::transfer(boost, ctx.sender());
}

public entry fun update_index(
    _: &AdminCap,
    index: &mut WaloogleIndex,
    new_blob_id: vector<u8>,
    ctx: &TxContext
) {
    index.index_blob_id = new_blob_id;
    index.last_updated = ctx.epoch();
    event::emit(IndexUpdated { new_blob_id, updated_at: ctx.epoch() });
}
```

### Test on testnet

```bash
cd contracts
sui move build --path . --build-env testnet
sui move test --path . --build-env testnet
sui client publish --gas-budget 100000000 --json 2>&1 | tee publish-testnet.json
```

**Success criteria:**
- Contract builds and all tests pass
- Deployed on testnet with a real package ID
- `boost_site()` callable — payment transfers to ABSURDITY_WALLET, Boost object created
- `update_index()` callable by AdminCap holder

---

## Stage 5 — Wire it together (local integration)

**Goal:** All pieces talk to each other. Crawler reads boosts from chain. Frontend reads from crawler output. Boost UI works against testnet.

### 5A — Crawler reads active boosts

Add to `crawl.js`:

```js
// Query all Boost objects, filter expired ones
// For each active boost: find the site in index, set boosted_until = expires_epoch
const boosts = await getActiveBoosts(suiClient, PACKAGE_ID);
for (const site of sites) {
  const boost = boosts.find(b => b.site_object_id === site.object_id);
  site.boosted_until = boost ? boost.expires_epoch : null;
}
```

### 5B — Frontend reads WaloogleIndex Sui object

Update `index-loader.js` to production mode:

```js
// 1. Fetch WaloogleIndex object from Sui
// 2. Extract index_blob_id
// 3. Fetch blob from Walrus aggregator
// 4. Parse JSON, initialise MiniSearch
const indexObj = await suiClient.getObject({ id: WALOOGLE_INDEX_OBJECT_ID, options: { showContent: true } });
const blobId = indexObj.data.content.fields.index_blob_id;
const indexData = await fetch(`https://aggregator.walrus.space/v1/blobs/${blobId}`).then(r => r.json());
```

### 5C — Boost page connects to testnet

Add `boost.html` to frontend:

```
Wallet connect → enter site object ID → select duration → see price → pay → confirm
```

Use `@mysten/sui` dapp-kit or vanilla wallet adapter.
Point at testnet contract. Use testnet SUI faucet to test.

**Success criteria:**
- Full flow works locally: crawl → index on Walrus → frontend reads from Walrus → search returns results → boosts appear first
- Boost payment on testnet transfers SUI to ABSURDITY_WALLET
- Boosted site appears at top of results before its expiry epoch

---

## Stage 6 — Production hardening

**Goal:** Make it robust enough to run unattended before first deployment.

- [ ] Crawler: retry logic (3 attempts per site, exponential backoff)
- [ ] Crawler: cap concurrent fetches at 10
- [ ] Crawler: graceful handling of malformed HTML, missing blobs, RPC timeouts
- [ ] Crawler: structured logging (JSON lines to stdout — Cloudflare Workers compatible)
- [ ] Frontend: loading state while index fetches (skeleton cards, not blank screen)
- [ ] Frontend: error state if index fails to load
- [ ] Frontend: search debounce (200ms)
- [ ] Frontend: category filter persists in URL params (`?q=defi&cat=infrastructure`)
- [ ] Boost contract: switch target from testnet → mainnet, redeploy
- [ ] Crawler: switch RPC and aggregator URLs to mainnet
- [ ] Run full crawl against mainnet, verify index.json looks correct
- [ ] Manual QA: search 10 different queries, check results make sense

**Success criteria:** The whole system runs end-to-end against mainnet with no manual intervention. Ready to deploy.

---

## Stage 7 — Deploy (out of scope for local plan)

Covered separately when ready:

- Deploy crawler to Cloudflare Workers (cron trigger)
- Deploy frontend to Walrus via site-builder
- Register waloogle.sui via SuiNS
- Point waloogle.wal.app at the deployed site object

---

## Folder structure at completion

```
Waloogle/
├── SPEC.md
├── BUILD_PLAN.md           ← this file
├── crawler/
│   ├── package.json
│   ├── crawl.js
│   ├── fetch-site.js
│   ├── classify.js
│   └── output/             ← gitignored
│       ├── index.json
│       └── state.json
├── contracts/
│   ├── Move.toml
│   ├── Move.testnet.toml
│   ├── Published.testnet.toml
│   └── sources/waloogle.move
└── frontend/
    ├── index.html
    ├── results.html
    ├── browse.html
    ├── boost.html
    ├── about.html
    ├── llms.txt
    ├── robots.txt
    ├── sitemap.xml
    ├── js/
    │   ├── search.js
    │   ├── render.js
    │   └── index-loader.js
    └── css/style.css
```

---

## Start here

```bash
cd "Desktop/Current Projects/SUI projects/Waloogle"
mkdir -p crawler/output contracts/sources frontend/js frontend/css
cd crawler && npm init -y && npm install @mysten/sui node-html-parser
node scripts/spike-enumerate.js
```

Stage 0. Thirty minutes. Go.
