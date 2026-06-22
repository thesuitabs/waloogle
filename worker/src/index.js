/**
 * Waloogle Crawler — Cloudflare Worker
 *
 * Supports the GitHub Actions crawler.
 * The full crawl runs in thesuitabs/waloogle-crawler. This Worker signs
 * on-chain index updates, records run freshness, verifies boosts, and fulfils
 * Builder publish/edit/claim callbacks.
 *
 * Runtime differences vs local crawl.js:
 *   - No filesystem  → state stored in Cloudflare KV
 *   - No child_process → Sui SDK signs the update_index transaction directly
 *   - Uses Web Crypto for SHA-256 (instead of Node crypto module)
 *   - nodejs_compat flag enables node-html-parser
 *
 * Required secrets (set via `wrangler secret put`):
 *   SUI_PRIVATE_KEY  — bech32 private key from `sui keytool export`
 *
 * Required KV namespace (see wrangler.toml):
 *   WALOOGLE_KV      — stores crawler state (content hashes per site)
 */

import { SuiClient }          from "@mysten/sui/client";
import { Ed25519Keypair }     from "@mysten/sui/keypairs/ed25519";
import { Transaction }        from "@mysten/sui/transactions";
import { decodeSuiPrivateKey } from "@mysten/sui/cryptography";
import { parse as parseHtml }                      from "node-html-parser";
import { buildStorageStatus, runStorageExtend }    from "./storage-extend.js";
import { handlePublishPing, handleEditPing, handleClaimPing, handlePublishContent, handlePublishReport, publishQueueHealth } from "./publish.js";

// ── KV keys ───────────────────────────────────────────────────────────────────

const KV_STATE_KEY = "crawler:state";   // JSON: { [object_id]: { hash, first_seen, last_crawled, last_changed } }
const KV_INDEX_KEY = "crawler:index";   // JSON: last deployed index array (for carry-forward on re-crawl)
const KV_LAST_RUN_KEY = "crawler:last_run";
const MAX_WALRUS_STORE_EPOCHS = 52;
const STALE_AFTER_SECONDS = 36 * 60 * 60;

// ── Category keywords (mirrors crawl.js) ─────────────────────────────────────

const CATEGORIES = {
  defi:           ["swap", "liquidity", "yield", "trading", "dex", "amm", "defi", "finance", "lending", "borrow"],
  gaming:         ["game", "play", "quest", "arcade", "tower", "defense", "battle", "rpg", "nft game"],
  social:         ["message", "chat", "community", "forum", "social", "messaging", "inbox", "mail", "encrypt"],
  infrastructure: ["bot", "api", "builder", "sdk", "deploy", "crawler", "indexer", "search", "node", "rpc", "telegram"],
  entertainment:  ["meme", "absurd", "lore", "video", "art", "music", "film", "creative", "gallery", "nft art"],
  dao:            ["governance", "vote", "proposal", "dao", "treasury", "multisig"],
  portfolio:      ["portfolio", "resume", "cv", "personal", "blog", "website"],
  education:      ["learn", "tutorial", "guide", "dictionary", "docs", "documentation", "course", "wiki", "reference", "explain"],
  forms:          ["form", "scroll", "sign", "signature", "survey", "questionnaire", "submission"],
  tools:          ["tool", "playground", "devtool", "utility", "converter", "calculator", "extension"],
  storage:        ["password manager", "custody", "immutable", "blob storage", "decentralized storage", "file storage", "vault storage"],
};

function classify(text) {
  const lower = (text || "").toLowerCase();
  let best = "other", bestScore = 0;
  for (const [cat, keywords] of Object.entries(CATEGORIES)) {
    const score = keywords.filter(k => new RegExp(`\\b${k}s?\\b`).test(lower)).length;
    if (score > bestScore) { bestScore = score; best = cat; }
  }
  return best;
}

// ── URL normalisation ─────────────────────────────────────────────────────────

const SKIP_NAMES = new Set(["(unnamed)", "my walrus site", "test site", "test", "walrus site"]);

function nameToWalUrl(name) {
  if (!name) return null;
  if (SKIP_NAMES.has(name.toLowerCase())) return null;
  const label = name
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  if (!label || label.length < 2) return null;
  return `https://${label}.wal.app`;
}

// ── Content hashing (Web Crypto) ──────────────────────────────────────────────

async function hashContent(html, llms) {
  const data   = new TextEncoder().encode((html || "") + (llms || ""));
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
}

// ── Fetch helpers ─────────────────────────────────────────────────────────────

const USER_AGENT = "Waloogle-Crawler/0.1 (+https://waloogle.wal.app)";

async function tryFetch(url, timeoutMs) {
  try {
    const r = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "User-Agent": USER_AGENT },
      redirect: "follow",
    });
    if (!r.ok) return null;
    const text = await r.text();
    if (text.length < 800) return null;
    return text;
  } catch {
    return null;
  }
}

async function tryFetchText(url) {
  try {
    const r = await fetch(url, {
      signal: AbortSignal.timeout(8_000),
      headers: { "User-Agent": USER_AGENT },
      redirect: "follow",
    });
    if (!r.ok) return null;
    const text = await r.text();
    const t = text.trim();
    if (t.startsWith("<!") || t.startsWith("<html") || t.startsWith("<HTML")) return null;
    if (t.length < 10) return null;
    return t;
  } catch {
    return null;
  }
}

function extractMetadata(html, llmsTxt) {
  const root    = parseHtml(html);
  const title   = root.querySelector("title")?.text?.trim()
    || root.querySelector("meta[property='og:title']")?.getAttribute("content")?.trim()
    || "";
  const metaDesc = root.querySelector("meta[name=description]")?.getAttribute("content")?.trim()
    || root.querySelector("meta[property='og:description']")?.getAttribute("content")?.trim()
    || "";
  const h1       = root.querySelector("h1")?.text?.replace(/\s+/g, " ").trim() || "";
  const body_text = root.querySelector("body")?.text?.replace(/\s+/g, " ").trim().slice(0, 800) || "";

  let description = "";
  if (llmsTxt && llmsTxt.length > 20) {
    description = llmsTxt.replace(/^#[^\n]*\n/, "").replace(/^>\s*/m, "").split("\n")[0].trim().slice(0, 300);
  }
  if (!description && metaDesc.length > 10) description = metaDesc.slice(0, 300);
  if (!description && h1.length > 5)        description = h1.slice(0, 200);
  if (!description)                          description = body_text.slice(0, 200);

  return { title, description, h1, body_text };
}

// ── Concurrency pool ──────────────────────────────────────────────────────────

async function runPool(items, fn, concurrency) {
  let i = 0;
  const results = new Array(items.length);
  const worker = async () => {
    while (i < items.length) {
      const idx = i++;
      results[idx] = await fn(items[idx], idx);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return results;
}

// ── Sui RPC ───────────────────────────────────────────────────────────────────

async function suiRpc(rpcUrl, method, params) {
  const r = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(20_000),
  });
  const json = await r.json();
  if (json.error) throw new Error(`RPC ${method}: ${json.error.message}`);
  return json.result;
}

// ── Boost map ─────────────────────────────────────────────────────────────────

async function fetchBoostMap(env) {
  const sysState = await suiRpc(env.SUI_RPC, "suix_getLatestSuiSystemState", []);
  const currentEpoch    = parseInt(sysState.epoch, 10);
  const epochStartMs    = parseInt(sysState.epochStartTimestampMs, 10);
  const epochDurationMs = parseInt(sysState.epochDurationMs, 10);

  const eventType = `${env.WALOOGLE_PACKAGE_ID}::waloogle::BoostCreated`;
  const boostMap  = {};
  let cursor = null;
  do {
    const result = await suiRpc(env.SUI_RPC, "suix_queryEvents", [
      { MoveEventType: eventType }, cursor, 50, false,
    ]);
    for (const ev of result.data) {
      const fields       = ev.parsedJson;
      const siteId       = fields.site_object_id;
      const expiresEpoch = parseInt(fields.expires_epoch, 10);
      const boostedUntil = epochStartMs + (expiresEpoch - currentEpoch) * epochDurationMs;
      if (!boostMap[siteId] || boostedUntil > boostMap[siteId]) {
        boostMap[siteId] = boostedUntil;
      }
    }
    cursor = result.hasNextPage ? result.nextCursor : null;
  } while (cursor);

  return boostMap;
}

// ── GraphQL enumeration ───────────────────────────────────────────────────────

async function enumerateAllSites(env) {
  const sites  = [];
  let cursor   = null;
  do {
    const body = JSON.stringify({
      query: `{
        objects(
          filter: { type: "${env.WALRUS_TYPE}" }
          first: 50
          ${cursor ? `after: "${cursor}"` : ""}
        ) {
          pageInfo { hasNextPage endCursor }
          nodes {
            address
            asMoveObject { contents { json } }
          }
        }
      }`,
    });
    const r    = await fetch(env.GRAPHQL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(20_000),
    });
    const data = await r.json();
    if (data.errors) throw new Error(data.errors[0].message);
    const obj  = data.data.objects;
    for (const node of obj.nodes) {
      const json = node.asMoveObject?.contents?.json || {};
      sites.push({ object_id: node.address, name: json.name || "(unnamed)" });
    }
    cursor = obj.pageInfo.hasNextPage ? obj.pageInfo.endCursor : null;
  } while (cursor);
  return sites;
}

// ── Walrus upload ─────────────────────────────────────────────────────────────

async function uploadToWalrus(env, data) {
  const requestedEpochs = parseInt(env.WALRUS_STORE_EPOCHS || `${MAX_WALRUS_STORE_EPOCHS}`, 10);
  const epochs = Math.min(
    Number.isFinite(requestedEpochs) && requestedEpochs > 0 ? requestedEpochs : MAX_WALRUS_STORE_EPOCHS,
    MAX_WALRUS_STORE_EPOCHS,
  );
  const url  = `${env.WALRUS_PUBLISHER}/v1/blobs?epochs=${epochs}`;
  const body = typeof data === "string" ? data : JSON.stringify(data);
  const r    = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body,
    signal: AbortSignal.timeout(60_000),
  });
  if (!r.ok) {
    const err = await r.text().catch(() => r.statusText);
    throw new Error(`Walrus upload failed (${r.status}): ${err}`);
  }
  const result = await r.json();
  const blobId = result?.newlyCreated?.blobObject?.blobId ?? result?.alreadyCertified?.blobId;
  if (!blobId) throw new Error(`Walrus upload: unexpected response shape`);
  return blobId;
}

// ── On-chain index update (via Sui SDK — no CLI needed) ───────────────────────

async function updateOnChainIndex(env, blobIdStr, siteCount) {
  // Decode the bech32 private key stored as a Worker secret
  const { secretKey } = decodeSuiPrivateKey(env.SUI_PRIVATE_KEY);
  const keypair = Ed25519Keypair.fromSecretKey(secretKey);

  const client = new SuiClient({ url: env.SUI_RPC });

  // Encode the blob ID string as vector<u8> (UTF-8 bytes)
  const blobBytes = Array.from(new TextEncoder().encode(blobIdStr));

  const tx = new Transaction();
  tx.moveCall({
    target: `${env.WALOOGLE_PACKAGE_ID}::waloogle::update_index`,
    arguments: [
      tx.object(env.ADMIN_CAP_ID),
      tx.object(env.WALOOGLE_INDEX_ID),
      tx.pure.vector("u8", blobBytes),
      tx.pure.u64(siteCount),
    ],
  });
  tx.setGasBudget(50_000_000);

  const result = await client.signAndExecuteTransaction({
    transaction: tx,
    signer:      keypair,
    options:     { showEffects: true },
  });

  const status = result?.effects?.status?.status;
  if (status && status !== "success") {
    throw new Error(`update_index tx failed: ${result.effects.status.error}`);
  }
  return result.digest;
}

async function readOnChainIndex(env) {
  try {
    const result = await suiRpc(env.SUI_RPC, "sui_getObject", [
      env.WALOOGLE_INDEX_ID,
      { showContent: true },
    ]);
    const fields = result?.data?.content?.fields;
    const bytes = fields?.index_blob_id;
    const blobId = Array.isArray(bytes)
      ? new TextDecoder().decode(new Uint8Array(bytes.map(Number)))
      : null;
    return {
      ok: true,
      blob_id: blobId,
      site_count: fields?.site_count ?? null,
      last_updated_epoch: fields?.last_updated_epoch ?? null,
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function safeJsonParse(value, fallback = null) {
  if (!value) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

async function buildHealthReport(env) {
  const now = Math.floor(Date.now() / 1000);
  const [lastRunRaw, indexRaw, stateRaw] = await Promise.all([
    env.WALOOGLE_KV.get(KV_LAST_RUN_KEY),
    env.WALOOGLE_KV.get(KV_INDEX_KEY),
    env.WALOOGLE_KV.get(KV_STATE_KEY),
  ]);
  const lastRun = safeJsonParse(lastRunRaw);
  const index = safeJsonParse(indexRaw, []);
  const state = safeJsonParse(stateRaw, {});
  const ageSeconds = lastRun?.timestamp ? now - lastRun.timestamp : null;
  const stale = ageSeconds == null || ageSeconds > STALE_AFTER_SECONDS;
  const onChain = await readOnChainIndex(env);
  const publishQueue = await publishQueueHealth(env).catch(() => null);
  const blobMatches = Boolean(
    lastRun?.blob_id &&
    onChain.ok &&
    onChain.blob_id &&
    onChain.blob_id === lastRun.blob_id,
  );
  const kvIndexRecords = Array.isArray(index) ? index.length : null;
  const kvTrackedSites = state && typeof state === "object" ? Object.keys(state).length : null;
  const onChainSiteCount = Number(onChain.site_count ?? 0);
  const canonicalIndexAvailable = Boolean(onChain.ok && onChain.blob_id && onChainSiteCount > 0);
  const unhealthy = stale || !canonicalIndexAvailable || (lastRun?.blob_id && onChain.ok && !blobMatches);

  return {
    service: "waloogle-crawler",
    status: unhealthy ? "degraded" : "ok",
    status_detail: canonicalIndexAvailable
      ? "canonical index is on-chain; KV crawler:index is an optional legacy carry-forward cache"
      : "canonical on-chain index is unavailable",
    cloud_run_ready: true,
    stale_after_seconds: STALE_AFTER_SECONDS,
    last_run_age_seconds: ageSeconds,
    last_run: lastRun,
    canonical_index: {
      source: "sui_object_walrus_blob",
      available: canonicalIndexAvailable,
      blob_id: onChain.blob_id ?? null,
      site_count: onChain.site_count ?? null,
      last_updated_epoch: onChain.last_updated_epoch ?? null,
    },
    kv: {
      role: "optional legacy carry-forward cache; live search and MantraRay use the on-chain blob",
      required_for_live_search: false,
      index_records: kvIndexRecords,
      tracked_sites: kvTrackedSites,
    },
    config: {
      walrus_store_epochs: Math.min(parseInt(env.WALRUS_STORE_EPOCHS || "52", 10) || 52, MAX_WALRUS_STORE_EPOCHS),
      max_walrus_store_epochs: MAX_WALRUS_STORE_EPOCHS,
      fetch_concurrency: parseInt(env.FETCH_CONCURRENCY || "8", 10),
      fetch_timeout_ms: parseInt(env.FETCH_TIMEOUT_MS || "12000", 10),
      has_sui_private_key: Boolean(env.SUI_PRIVATE_KEY),
      has_auth_token: Boolean(env.CF_AUTH_TOKEN),
    },
    on_chain: onChain,
    publish_queue: publishQueue,
    checks: {
      last_run_present: Boolean(lastRun),
      last_run_fresh: !stale,
      canonical_index_available: canonicalIndexAvailable,
      index_available_for_search: canonicalIndexAvailable,
      kv_index_cache_populated: Boolean(kvIndexRecords && kvIndexRecords > 0),
      index_available_in_kv: Boolean(kvIndexRecords && kvIndexRecords > 0),
      on_chain_read_ok: onChain.ok,
      on_chain_blob_matches_last_run: blobMatches,
      publish_queue_healthy: publishQueue ? publishQueue.healthy : null,
    },
  };
}

function constantTimeBearerMatches(bearer, expectedToken) {
  if (!bearer || !expectedToken) return false;
  const expected = `Bearer ${expectedToken}`;
  const a = new TextEncoder().encode(bearer);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i++) {
    diff |= (a[i] || 0) ^ (b[i] || 0);
  }
  return diff === 0;
}

// ── Main crawl logic ──────────────────────────────────────────────────────────

async function runCrawl(env) {
  const log = (...args) => console.log("[waloogle]", ...args);
  const startTime = Date.now();

  log("Crawl starting");

  // 1. Load previous state and index from KV
  const [prevStateJson, prevIndexJson] = await Promise.all([
    env.WALOOGLE_KV.get(KV_STATE_KEY),
    env.WALOOGLE_KV.get(KV_INDEX_KEY),
  ]);
  const prevState    = prevStateJson    ? JSON.parse(prevStateJson)    : {};
  const prevIndexArr = prevIndexJson    ? JSON.parse(prevIndexJson)    : [];
  const prevIndexMap = {};
  prevIndexArr.forEach(r => { prevIndexMap[r.object_id] = r; });

  log(`Previous state: ${Object.keys(prevState).length} sites tracked`);

  // 2. Fetch active boosts
  log("Fetching on-chain boosts…");
  let boostMap = {};
  try {
    boostMap = await fetchBoostMap(env);
    log(`Boosts: ${Object.keys(boostMap).length} active`);
  } catch (e) {
    log(`Boost fetch failed (non-fatal): ${e.message}`);
  }

  // 3. Enumerate all Walrus sites
  log("Enumerating Walrus sites…");
  const allSites = await enumerateAllSites(env);
  log(`Found ${allSites.length} total sites`);

  // 4. Filter to crawlable (named sites only)
  const crawlable = allSites
    .map(s => ({ ...s, url: nameToWalUrl(s.name) }))
    .filter(s => s.url !== null);
  log(`Crawlable (named): ${crawlable.length}`);

  // 5. Crawl with change detection
  const concurrency = parseInt(env.FETCH_CONCURRENCY) || 8;
  const timeoutMs   = parseInt(env.FETCH_TIMEOUT_MS)  || 12_000;
  let fetched = 0, unchanged = 0, skipped = 0;
  const index    = [];
  const newState = { ...prevState };
  const now      = Math.floor(Date.now() / 1000);

  await runPool(crawlable, async (site) => {
    const { object_id, name, url } = site;

    const html = await tryFetch(url, timeoutMs);
    if (!html) {
      if (prevIndexMap[object_id]) {
        index.push({
          ...prevIndexMap[object_id],
          boosted_until: boostMap[object_id] ?? prevIndexMap[object_id]?.boosted_until ?? null,
          last_crawled:  now,
        });
        unchanged++;
      } else {
        skipped++;
      }
      return;
    }

    const llms = await tryFetchText(`${url}/llms.txt`);
    const hash = await hashContent(html, llms);

    if (prevState[object_id]?.hash === hash && prevIndexMap[object_id]) {
      index.push({
        ...prevIndexMap[object_id],
        boosted_until: boostMap[object_id] ?? prevIndexMap[object_id]?.boosted_until ?? null,
        last_crawled:  now,
      });
      newState[object_id] = { ...prevState[object_id], last_crawled: now };
      unchanged++;
      return;
    }

    const meta       = extractMetadata(html, llms);
    const searchText = [meta.title, meta.description, meta.h1, meta.body_text].join(" ");
    const category   = classify(searchText);

    const record = {
      object_id,
      name,
      url,
      title:         meta.title || name,
      description:   meta.description,
      h1:            meta.h1,
      body_text:     meta.body_text,
      category,
      has_llms:      !!llms,
      boosted_until: boostMap[object_id] ?? prevIndexMap[object_id]?.boosted_until ?? null,
      first_seen:    prevState[object_id]?.first_seen ?? now,
      last_crawled:  now,
      last_changed:  now,
    };
    index.push(record);
    newState[object_id] = {
      hash,
      first_seen:   record.first_seen,
      last_crawled: now,
      last_changed: now,
    };
    fetched++;
  }, concurrency);

  log(`Crawl done — new/updated: ${fetched}, unchanged: ${unchanged}, skipped: ${skipped}`);

  // Carry forward sites not processed this run
  for (const [oid, record] of Object.entries(prevIndexMap)) {
    if (!index.find(r => r.object_id === oid)) {
      index.push({ ...record, boosted_until: boostMap[oid] ?? record.boosted_until ?? null });
    }
  }

  // Deduplicate by URL
  const byUrl = new Map();
  for (const r of index) {
    const existing = byUrl.get(r.url);
    if (!existing || (r.last_changed || 0) >= (existing.last_changed || 0)) byUrl.set(r.url, r);
  }
  const deduped = [...byUrl.values()];

  // Sort: actively boosted first (boosted_until > now), then newest
  const sortNow = Date.now();
  deduped.sort((a, b) => {
    const aActive = a.boosted_until && a.boosted_until > sortNow;
    const bActive = b.boosted_until && b.boosted_until > sortNow;
    if (aActive && !bActive) return -1;
    if (!aActive && bActive) return 1;
    return (b.first_seen || 0) - (a.first_seen || 0);
  });

  log(`Final index: ${deduped.length} sites`);

  // 6. Upload index to Walrus
  log("Uploading index to Walrus…");
  const indexJson = JSON.stringify(deduped, null, 2);
  const blobId    = await uploadToWalrus(env, indexJson);
  log(`Walrus blob ID: ${blobId}`);

  // 7. Update on-chain WaloogleIndex
  log("Updating WaloogleIndex on-chain…");
  const digest = await updateOnChainIndex(env, blobId, deduped.length);
  log(`On-chain update tx: ${digest}`);

  // 8. Persist new state and index to KV
  await Promise.all([
    env.WALOOGLE_KV.put(KV_STATE_KEY, JSON.stringify(newState)),
    env.WALOOGLE_KV.put(KV_INDEX_KEY, indexJson),
    env.WALOOGLE_KV.put(KV_LAST_RUN_KEY, JSON.stringify({
      timestamp:   now,
      sites_total: allSites.length,
      sites_indexed: deduped.length,
      new_updated: fetched,
      unchanged,
      skipped,
      blob_id:     blobId,
      tx_digest:   digest,
      elapsed_ms:  Date.now() - startTime,
    })),
  ]);

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  log(`Complete. ${deduped.length} sites, blob: ${blobId}, tx: ${digest}, ${elapsed}s`);

  return {
    sites_total:   allSites.length,
    sites_indexed: deduped.length,
    new_updated:   fetched,
    unchanged,
    skipped,
    blob_id:       blobId,
    tx_digest:     digest,
    elapsed_ms:    Date.now() - startTime,
  };
}

// ── Worker entry point ────────────────────────────────────────────────────────

export default {
  // Cron trigger
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runCrawl(env));
  },

  // HTTP trigger — useful for manual runs and health checks
  // GET /              → last run stats from KV
  // POST /crawl        → trigger a crawl immediately (add auth header check in prod)
  async fetch(request, env, ctx) {
    const url    = new URL(request.url);
    const bearer = request.headers.get("Authorization");

    // Simple token gate for manual triggers
    // Set CF_AUTH_TOKEN secret: wrangler secret put CF_AUTH_TOKEN
    const isAuthed = constantTimeBearerMatches(bearer, env.CF_AUTH_TOKEN);

    if (url.pathname === "/crawl" && request.method === "POST") {
      if (!isAuthed) {
        return new Response("Unauthorized", { status: 401 });
      }
      ctx.waitUntil(runCrawl(env));
      return Response.json({ ok: true, message: "Crawl triggered" });
    }

    // POST /crawl/report — called by Mac crawler after completing a run.
    // Writes crawler:last_run to KV so /health can report freshness without the Worker running the crawl itself.
    // Body: { blob_id, site_count, indexed_count, duration_ms }
    if (url.pathname === "/crawl/report" && request.method === "POST") {
      if (!isAuthed) return new Response("Unauthorized", { status: 401 });
      let body = {};
      try { body = await request.json(); } catch { return new Response("Bad JSON", { status: 400 }); }
      if (!body.blob_id) return new Response("Missing blob_id", { status: 400 });
      const record = {
        blob_id:       body.blob_id,
        site_count:    body.site_count    ?? null,
        indexed_count: body.indexed_count ?? null,
        duration_ms:   body.duration_ms   ?? null,
        timestamp:     Math.floor(Date.now() / 1000),  // seconds, matches buildHealthReport
        reported_at:   new Date().toISOString(),
      };
      await env.WALOOGLE_KV.put(KV_LAST_RUN_KEY, JSON.stringify(record));
      return Response.json({ ok: true, recorded: record });
    }

    // POST /index/update — called by the GitHub Actions crawler after it stores
    // the index blob on Walrus. The AdminCap is non-transferable, so the
    // update_index signing must happen here with this Worker's key.
    // Body: { blob_id, site_count, indexed_count? }
    if (url.pathname === "/index/update" && request.method === "POST") {
      if (!isAuthed) return new Response("Unauthorized", { status: 401 });
      let body = {};
      try { body = await request.json(); } catch { return new Response("Bad JSON", { status: 400 }); }
      if (!body.blob_id) return new Response("Missing blob_id", { status: 400 });
      try {
        const digest = await updateOnChainIndex(env, body.blob_id, Number(body.site_count ?? 0));
        const record = {
          blob_id:       body.blob_id,
          site_count:    body.site_count    ?? null,
          indexed_count: body.indexed_count ?? null,
          duration_ms:   body.duration_ms   ?? null,
          timestamp:     Math.floor(Date.now() / 1000),
          reported_at:   new Date().toISOString(),
        };
        await env.WALOOGLE_KV.put(KV_LAST_RUN_KEY, JSON.stringify(record));
        return Response.json({ ok: true, digest });
      } catch (e) {
        return Response.json({ ok: false, error: String(e?.message || e) }, { status: 500 });
      }
    }

    // POST /index/site — authenticated one-site indexing backfill. Dispatches
    // a GH runner job because Walrus CLI storage is not reliable inside Workers.
    // Body: { siteObjectId, domain: "name.sui" }
    if (url.pathname === "/index/site" && request.method === "POST") {
      if (!isAuthed) return new Response("Unauthorized", { status: 401 });
      let body = {};
      try { body = await request.json(); } catch { return new Response("Bad JSON", { status: 400 }); }
      const { siteObjectId, domain } = body;
      if (!siteObjectId?.startsWith?.("0x")) return Response.json({ ok: false, error: "missing/bad siteObjectId" }, { status: 400 });
      if (!domain || !/^[a-z0-9-]{3,63}\.sui$/.test(domain)) return Response.json({ ok: false, error: "missing/bad domain" }, { status: 400 });
      if (!env.GH_DISPATCH_TOKEN) return Response.json({ ok: false, error: "GH_DISPATCH_TOKEN not configured" }, { status: 503 });
      const gh = await fetch(`https://api.github.com/repos/${env.GH_REPO || "thesuitabs/waloogle-crawler"}/dispatches`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${env.GH_DISPATCH_TOKEN}`,
          "Accept": "application/vnd.github+json",
          "User-Agent": "waloogle-crawler-worker",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ event_type: "index-site", client_payload: { siteObjectId, domain } }),
      });
      if (gh.status === 204) {
        return Response.json({ ok: true, dispatched: true, siteObjectId, domain });
      }
      return Response.json({ ok: false, dispatched: false, gh_status: gh.status }, { status: 502 });
    }

    // POST /boost-ping — public, called from boost.html after a successful boost tx.
    // Verifies a recent BoostCreated event exists on-chain (never trusts the client),
    // debounces (one crawl per 2h burst), then fires a GitHub repository_dispatch.
    if (url.pathname === "/boost-ping") {
      const CORS = {
        "Access-Control-Allow-Origin":  "*",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      };
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
      if (request.method === "POST") {
        let body = {};
        try { body = await request.json(); } catch {}
        const now = Date.now();
        const debounceKey = "boost:last_dispatch";
        const last = await env.WALOOGLE_KV.get(debounceKey);
        if (last && now - Number(last) < 2 * 60 * 60 * 1000) {
          return Response.json({ ok: true, dispatched: false, reason: "debounced — crawl already queued recently" }, { headers: CORS });
        }
        // On-chain verification: a BoostCreated event in the last 30 minutes
        let verified = false;
        try {
          const events = await suiRpc(env.SUI_RPC, "suix_queryEvents", [
            { MoveEventType: `${env.WALOOGLE_PACKAGE_ID}::waloogle::BoostCreated` },
            null, 5, true,
          ]);
          verified = (events?.data ?? []).some(ev => Number(ev.timestampMs) > now - 30 * 60 * 1000);
        } catch {}
        if (!verified) {
          return Response.json({ ok: false, dispatched: false, reason: "no recent boost found on-chain" }, { status: 400, headers: CORS });
        }
        if (!env.GH_DISPATCH_TOKEN) {
          return Response.json({ ok: false, dispatched: false, reason: "GH_DISPATCH_TOKEN not configured" }, { status: 503, headers: CORS });
        }
        const gh = await fetch(`https://api.github.com/repos/${env.GH_REPO || "thesuitabs/waloogle-crawler"}/dispatches`, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${env.GH_DISPATCH_TOKEN}`,
            "Accept":        "application/vnd.github+json",
            "User-Agent":    "waloogle-crawler-worker",
            "Content-Type":  "application/json",
          },
          body: JSON.stringify({
            event_type: "boost-crawl",
            client_payload: { site_object_id: body.site_object_id ?? null, digest: body.digest ?? null },
          }),
        });
        if (gh.status === 204) {
          await env.WALOOGLE_KV.put(debounceKey, String(now));
          return Response.json({ ok: true, dispatched: true }, { headers: CORS });
        }
        return Response.json({ ok: false, dispatched: false, gh_status: gh.status }, { status: 502, headers: CORS });
      }
    }

    // GET /storage/status — on-chain view of treasury-owned blobs + expiry + WAL balance.
    // POST /storage/extend — auto-extend expiring blobs (policy: <=5 epochs left -> +26).
    // Called daily by the aooa-webhook ops heartbeat via service binding.
    // See docs/plans/STORAGE_RENEWAL_PIPELINE.md.
    if (url.pathname === "/storage/status" && request.method === "GET") {
      if (!isAuthed) return new Response("Unauthorized", { status: 401 });
      try {
        const status = await buildStorageStatus(env);
        return Response.json(status);
      } catch (e) {
        return Response.json({ ok: false, error: String(e?.message || e) }, { status: 500 });
      }
    }

    if (url.pathname === "/storage/extend" && request.method === "POST") {
      if (!isAuthed) return new Response("Unauthorized", { status: 401 });
      let body = {};
      try { body = await request.json(); } catch {}
      try {
        const result = await runStorageExtend(env, { dryRun: body.dry_run === true });
        return Response.json(result, { status: result.ok ? 200 : 500 });
      } catch (e) {
        return Response.json({ ok: false, needs_rob: true, error: String(e?.message || e) }, { status: 500 });
      }
    }

    // ── Waloogle Builder fulfilment (see src/publish.js) ──────────────────────
    // POST /publish-ping — public+CORS, called by build.html after a paid publish.
    // Verifies payment on-chain, queues content in KV, dispatches GH store-blob job.
    if (url.pathname === "/publish-ping") {
      return handlePublishPing(request, env, ctx);
    }
    // POST /edit-ping — public+CORS, called by build.html after a paid edit.
    if (url.pathname === "/edit-ping") {
      return handleEditPing(request, env, ctx);
    }
    // POST /claim-ping — public+CORS, called by claim.html after a paid claim.
    // Verifies name+fee on-chain, then dispatches an index-site crawl. No blob storage.
    if (url.pathname === "/claim-ping") {
      return handleClaimPing(request, env, ctx);
    }
    // GET /publish-content/<digest> — GH Actions runner fetches queued content.
    if (url.pathname.startsWith("/publish-content/") && request.method === "GET") {
      if (!isAuthed) return new Response("Unauthorized", { status: 401 });
      return handlePublishContent(env, url.pathname.slice("/publish-content/".length));
    }
    // POST /publish-report — GH Actions runner reports stored/failed.
    if (url.pathname === "/publish-report" && request.method === "POST") {
      if (!isAuthed) return new Response("Unauthorized", { status: 401 });
      return handlePublishReport(request, env);
    }

    if (url.pathname === "/" || url.pathname === "/health") {
      const health = await buildHealthReport(env);
      // Always 200 — Worker is alive. Health status is in the JSON body (checked by ops heartbeat).
      return Response.json(health, { status: 200 });
    }

    return new Response("Not found", { status: 404 });
  },
};
