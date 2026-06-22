// ─────────────────────────────────────────────────────────────────────────────
// Waloogle Builder — publish fulfilment (session 2 of WALOOGLE_BUILDER_PLAN.md)
//
// build.html takes the customer's payment in ONE PTB (SuiNS name + $9 fee →
// treasury + Site object). The page content blob is NOT stored by the browser
// (customers hold no WAL). Instead build.html POSTs here; we:
//   1. verify the payment on-chain (never trust the client),
//   2. queue the content in KV,
//   3. fire a GitHub repository_dispatch — the Actions runner stores the blob
//      with the ops wallet (which holds WAL) and reports back.
//
// Routes (wired in index.js):
//   POST /publish-ping            public+CORS — called by build.html after payment
//   GET  /publish-content/<digest> authed     — GH runner fetches queued content
//   POST /publish-report          authed      — GH runner reports stored/failed
//   (health: publishQueueHealth() is merged into /health by index.js)
//
// KV keys:
//   publish:job:<digest>     {status: queued|dispatched|stored|failed, ...}
//   publish:content:<digest> base64 page content (TTL 7 days)
//   publish:queue            JSON array of digests not yet stored
// ─────────────────────────────────────────────────────────────────────────────

const TREASURY_ADDRESS =
  "0xce4be8bcc98ee6a8ffdf3da5b7ae9d6ab14f77f112a9df81e966903c19b4295f";

const MAX_CONTENT_B64 = 2_000_000;    // ~1.5MB decoded — pages may embed compressed images (frontend caps at 1.4MB)
const MAX_EPOCHS      = 26;           // ~1 year, what the customer paid for
const MIN_FEE_USD     = 6;            // verify ≥ $6 landed (fee is $9; allows oracle drift)
const MIN_FEE_MIST_ABS = 1_000_000_000n; // …and never less than 1 SUI absolute
const MIN_EDIT_FEE_USD = 2.75;         // customer pays $3; allow small oracle drift
const MIN_EDIT_FEE_MIST_ABS = 50_000_000n;
const MIN_CLAIM_FEE_USD = 1.5;         // claim fee is $2; allow oracle drift
const MIN_CLAIM_FEE_MIST_ABS = 50_000_000n; // …never less than 0.05 SUI absolute
const MAX_TX_AGE_MS   = 24 * 60 * 60 * 1000;
const STUCK_AFTER_S   = 10 * 60;      // queued/dispatched older than this = needs-rob

const HERMES_SUI_USD =
  "https://hermes.pyth.network/v2/updates/price/latest?ids[]=0x23d7315113f5b1d3ba7a83604c44b94d79f4fd69af77f804fc7f920a6dc65744";

const CORS = {
  "Access-Control-Allow-Origin":  "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

// ── helpers ──────────────────────────────────────────────────────────────────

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

async function suiUsdSpot() {
  try {
    const r = await fetch(HERMES_SUI_USD, { signal: AbortSignal.timeout(8_000) });
    const d = await r.json();
    const p = d?.parsed?.[0]?.price;
    if (p) return Number(p.price) * Math.pow(10, p.expo);
  } catch {}
  return null; // oracle down → fall back to absolute MIST floor only
}

async function getJob(env, digest)  { return JSON.parse((await env.WALOOGLE_KV.get(`publish:job:${digest}`)) || "null"); }
async function putJob(env, digest, job) { await env.WALOOGLE_KV.put(`publish:job:${digest}`, JSON.stringify(job)); }

async function queueList(env) { return JSON.parse((await env.WALOOGLE_KV.get("publish:queue")) || "[]"); }
async function queueSave(env, list) { await env.WALOOGLE_KV.put("publish:queue", JSON.stringify(list)); }

const MAX_EXTRA          = 4;        // companion resources (e.g. /llms.txt) per publish
const MAX_EXTRA_B64      = 400_000;  // ~300KB decoded — companions are small (llms.txt ~1-2KB)
// Validate optional companion resources. Returns a clean array, or [] if absent/invalid.
// Companions are BEST-EFFORT — bad shape never blocks the paid publish, it just drops them.
function sanitizeExtra(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const e of raw.slice(0, MAX_EXTRA)) {
    if (!e || typeof e !== "object") continue;
    const path = e.path, blobId = e.blobId, content_b64 = e.content_b64;
    if (typeof path !== "string" || !/^\/[A-Za-z0-9._\-/]{1,64}$/.test(path)) continue;
    if (typeof blobId !== "string" || blobId.length < 1 || blobId.length > 64) continue;
    if (typeof content_b64 !== "string" || content_b64.length < 1 || content_b64.length > MAX_EXTRA_B64) continue;
    out.push({ path, blobId, content_b64 });
  }
  return out;
}

// ── on-chain verification ────────────────────────────────────────────────────

async function verifyPaidPublish(env, { digest, siteObjectId }) {
  const tx = await suiRpc(env.SUI_RPC, "sui_getTransactionBlock", [digest, {
    showEffects: true, showObjectChanges: true, showBalanceChanges: true,
  }]);

  if (tx?.effects?.status?.status !== "success") {
    return { ok: false, reason: "tx not successful on-chain" };
  }
  const ts = Number(tx.timestampMs || 0);
  if (!ts || Date.now() - ts > MAX_TX_AGE_MS) {
    return { ok: false, reason: "tx too old (>24h)" };
  }

  // 1. The claimed Site object must have been CREATED in this tx with the right type.
  const siteType = env.WALRUS_TYPE || "::site::Site";
  const created = (tx.objectChanges || []).find((c) =>
    c.type === "created" && c.objectId === siteObjectId && (c.objectType || "").includes(siteType.split("::").slice(-2).join("::")));
  if (!created) {
    return { ok: false, reason: "claimed site object was not created in this tx" };
  }

  // 2. The publish fee must have landed in the treasury.
  const feeMist = (tx.balanceChanges || [])
    .filter((b) => (b.coinType || "").endsWith("::sui::SUI") && b.owner?.AddressOwner?.toLowerCase?.() === TREASURY_ADDRESS)
    .reduce((acc, b) => acc + BigInt(b.amount), 0n);
  if (feeMist < MIN_FEE_MIST_ABS) {
    return { ok: false, reason: `treasury received ${feeMist} MIST (< 1 SUI floor)` };
  }
  const spot = await suiUsdSpot();
  if (spot) {
    const feeUsd = Number(feeMist) / 1e9 * spot;
    if (feeUsd < MIN_FEE_USD) {
      return { ok: false, reason: `fee ≈ $${feeUsd.toFixed(2)} (< $${MIN_FEE_USD} minimum)` };
    }
  }

  return { ok: true, feeMist: feeMist.toString(), sender: tx.transaction?.data?.sender ?? null, timestampMs: ts };
}

async function verifyPaidEdit(env, { digest, siteObjectId, sender }) {
  const tx = await suiRpc(env.SUI_RPC, "sui_getTransactionBlock", [digest, {
    showEffects: true, showObjectChanges: true, showBalanceChanges: true,
  }]);

  if (tx?.effects?.status?.status !== "success") {
    return { ok: false, reason: "tx not successful on-chain" };
  }
  const ts = Number(tx.timestampMs || 0);
  if (!ts || Date.now() - ts > MAX_TX_AGE_MS) {
    return { ok: false, reason: "tx too old (>24h)" };
  }

  const txSender = tx.transaction?.data?.sender ?? null;
  if (sender && txSender && sender.toLowerCase() !== txSender.toLowerCase()) {
    return { ok: false, reason: "sender does not match transaction signer" };
  }

  const siteType = env.WALRUS_TYPE || "::site::Site";
  const mutated = (tx.objectChanges || []).some((c) =>
    c.type === "mutated" &&
    c.objectId === siteObjectId &&
    (c.objectType || "").includes(siteType.split("::").slice(-2).join("::")));
  if (!mutated) {
    return { ok: false, reason: "claimed site object was not mutated in this tx" };
  }

  const feeMist = (tx.balanceChanges || [])
    .filter((b) => (b.coinType || "").endsWith("::sui::SUI") && b.owner?.AddressOwner?.toLowerCase?.() === TREASURY_ADDRESS)
    .reduce((acc, b) => acc + BigInt(b.amount), 0n);
  if (feeMist < MIN_EDIT_FEE_MIST_ABS) {
    return { ok: false, reason: `treasury received ${feeMist} MIST (< edit floor)` };
  }
  const spot = await suiUsdSpot();
  if (spot) {
    const feeUsd = Number(feeMist) / 1e9 * spot;
    if (feeUsd < MIN_EDIT_FEE_USD) {
      return { ok: false, reason: `fee ≈ $${feeUsd.toFixed(2)} (< $${MIN_EDIT_FEE_USD} minimum)` };
    }
  }

  return { ok: true, feeMist: feeMist.toString(), sender: txSender, timestampMs: ts };
}

// Verify a claim-your-site tx: a SuiNS name was registered AND our claim fee
// landed in the treasury AND the named site is the one claimed. No blob is
// stored — the site already exists on Walrus; we only re-index it under its
// new name.
async function verifyPaidClaim(env, { digest, siteObjectId }) {
  const tx = await suiRpc(env.SUI_RPC, "sui_getTransactionBlock", [digest, {
    showEffects: true, showObjectChanges: true, showBalanceChanges: true,
  }]);

  if (tx?.effects?.status?.status !== "success") {
    return { ok: false, reason: "tx not successful on-chain" };
  }
  const ts = Number(tx.timestampMs || 0);
  if (!ts || Date.now() - ts > MAX_TX_AGE_MS) {
    return { ok: false, reason: "tx too old (>24h)" };
  }

  // 1. A SuiNS registration NFT must have been created (the name was bought).
  const nftHint = env.SUINS_NFT_TYPE_HINT || "SuinsRegistration";
  const nameNft = (tx.objectChanges || []).find((c) =>
    c.type === "created" && (c.objectType || "").includes(nftHint));
  if (!nameNft) {
    return { ok: false, reason: "no SuiNS name was registered in this tx" };
  }

  // 2. The claimed Site object must be referenced in the tx (it's an existing
  // object the name now points at — appears as a mutated/wrapped input).
  const siteType = env.WALRUS_TYPE || "::site::Site";
  const siteSeen = (tx.objectChanges || []).some((c) =>
    c.objectId === siteObjectId && (c.objectType || "").includes(siteType.split("::").slice(-2).join("::")));
  if (!siteSeen) {
    // not fatal — setUserData stores the id as a string, not an object input;
    // accept but flag so we can audit. We still gate on the fee below.
  }

  // 3. The claim fee must have landed in the treasury.
  const feeMist = (tx.balanceChanges || [])
    .filter((b) => (b.coinType || "").endsWith("::sui::SUI") && b.owner?.AddressOwner?.toLowerCase?.() === TREASURY_ADDRESS)
    .reduce((acc, b) => acc + BigInt(b.amount), 0n);
  if (feeMist < MIN_CLAIM_FEE_MIST_ABS) {
    return { ok: false, reason: `treasury received ${feeMist} MIST (< claim floor)` };
  }
  const spot = await suiUsdSpot();
  if (spot) {
    const feeUsd = Number(feeMist) / 1e9 * spot;
    if (feeUsd < MIN_CLAIM_FEE_USD) {
      return { ok: false, reason: `fee ≈ $${feeUsd.toFixed(2)} (< $${MIN_CLAIM_FEE_USD} minimum)` };
    }
  }

  return { ok: true, feeMist: feeMist.toString(), sender: tx.transaction?.data?.sender ?? null, timestampMs: ts, site_referenced: siteSeen };
}

// ── routes ───────────────────────────────────────────────────────────────────

// POST /claim-ping — public+CORS, called by claim.html after a paid claim.
// Verifies the name purchase + fee on-chain, then fires an index-site dispatch
// so the (previously anonymous) site enters the searchable index under its name.
export async function handleClaimPing(request, env, ctx) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (request.method !== "POST")    return new Response("Method not allowed", { status: 405, headers: CORS });

  let body = {};
  try { body = await request.json(); } catch { return Response.json({ ok: false, reason: "bad JSON" }, { status: 400, headers: CORS }); }

  const { digest, siteObjectId, domain } = body;
  if (!digest || typeof digest !== "string" || digest.length > 64) return Response.json({ ok: false, reason: "missing/bad digest" }, { status: 400, headers: CORS });
  if (!siteObjectId?.startsWith?.("0x")) return Response.json({ ok: false, reason: "missing/bad siteObjectId" }, { status: 400, headers: CORS });
  if (!domain || !/^[a-z0-9-]{3,63}\.sui$/.test(domain)) return Response.json({ ok: false, reason: "missing/bad domain" }, { status: 400, headers: CORS });

  // dedupe — one index dispatch per claim digest
  const key = `claim:job:${digest}`;
  const existing = JSON.parse((await env.WALOOGLE_KV.get(key)) || "null");
  if (existing) return Response.json({ ok: true, status: existing.status, reason: "already processed" }, { headers: CORS });

  let verdict;
  try { verdict = await verifyPaidClaim(env, { digest, siteObjectId }); }
  catch (e) { return Response.json({ ok: false, reason: `verification error: ${String(e?.message || e)}` }, { status: 502, headers: CORS }); }
  if (!verdict.ok) return Response.json({ ok: false, reason: verdict.reason }, { status: 400, headers: CORS });

  const job = {
    status: "indexing", kind: "claim", digest, siteObjectId, domain,
    fee_mist: verdict.feeMist, sender: verdict.sender, site_referenced: verdict.site_referenced,
    claimed_at: Math.floor(Date.now() / 1000),
  };

  let dispatched = false;
  if (env.GH_DISPATCH_TOKEN) {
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
    dispatched = gh.status === 204;
    if (dispatched) job.status = "dispatched";
  }
  await env.WALOOGLE_KV.put(key, JSON.stringify(job), { expirationTtl: 14 * 24 * 3600 });

  return Response.json({ ok: true, status: job.status, dispatched }, { headers: CORS });
}

export async function handlePublishPing(request, env, ctx) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (request.method !== "POST")    return new Response("Method not allowed", { status: 405, headers: CORS });

  let body = {};
  try { body = await request.json(); } catch { return Response.json({ ok: false, reason: "bad JSON" }, { status: 400, headers: CORS }); }

  const { digest, siteObjectId, nftId, domain, blobId, content_b64 } = body;
  const epochs = Math.min(Math.max(parseInt(body.epochs || MAX_EPOCHS, 10) || MAX_EPOCHS, 1), MAX_EPOCHS);

  // shape checks
  if (!digest || typeof digest !== "string" || digest.length > 64) return Response.json({ ok: false, reason: "missing/bad digest" }, { status: 400, headers: CORS });
  if (!siteObjectId?.startsWith?.("0x")) return Response.json({ ok: false, reason: "missing/bad siteObjectId" }, { status: 400, headers: CORS });
  if (!blobId || typeof blobId !== "string" || blobId.length > 64) return Response.json({ ok: false, reason: "missing/bad blobId" }, { status: 400, headers: CORS });
  if (!content_b64 || typeof content_b64 !== "string") return Response.json({ ok: false, reason: "missing content" }, { status: 400, headers: CORS });
  if (content_b64.length > MAX_CONTENT_B64) return Response.json({ ok: false, reason: "content too large" }, { status: 413, headers: CORS });
  if (domain && !/^[a-z0-9-]{3,63}\.sui$/.test(domain)) return Response.json({ ok: false, reason: "bad domain" }, { status: 400, headers: CORS });

  // dedupe — one fulfilment per payment digest, ever
  const existing = await getJob(env, digest);
  if (existing) return Response.json({ ok: true, status: existing.status, reason: "already queued" }, { headers: CORS });

  // on-chain verification (never trust the client)
  let verdict;
  try { verdict = await verifyPaidPublish(env, { digest, siteObjectId }); }
  catch (e) { return Response.json({ ok: false, reason: `verification error: ${String(e?.message || e)}` }, { status: 502, headers: CORS }); }
  if (!verdict.ok) return Response.json({ ok: false, reason: verdict.reason }, { status: 400, headers: CORS });

  // optional companion resources (e.g. /llms.txt) — stored best-effort alongside the page
  const extra = sanitizeExtra(body.extra);

  // queue
  const job = {
    status: "queued", digest, siteObjectId, nftId: nftId ?? null, domain: domain ?? null,
    blob_id: blobId, epochs, fee_mist: verdict.feeMist, sender: verdict.sender,
    queued_at: Math.floor(Date.now() / 1000),
    ...(extra.length ? { extra: extra.map((e) => ({ path: e.path, blob_id: e.blobId })) } : {}),
  };
  await env.WALOOGLE_KV.put(`publish:content:${digest}`, content_b64, { expirationTtl: 7 * 24 * 3600 });
  if (extra.length) await env.WALOOGLE_KV.put(`publish:extra:${digest}`, JSON.stringify(extra), { expirationTtl: 7 * 24 * 3600 });
  await putJob(env, digest, job);
  const q = await queueList(env);
  if (!q.includes(digest)) { q.push(digest); await queueSave(env, q); }

  // dispatch the storage job to GitHub Actions
  let dispatched = false;
  if (env.GH_DISPATCH_TOKEN) {
    const gh = await fetch(`https://api.github.com/repos/${env.GH_REPO || "thesuitabs/waloogle-crawler"}/dispatches`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${env.GH_DISPATCH_TOKEN}`,
        "Accept": "application/vnd.github+json",
        "User-Agent": "waloogle-crawler-worker",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ event_type: "publish-store", client_payload: { digest } }),
    });
    dispatched = gh.status === 204;
    if (dispatched) { job.status = "dispatched"; await putJob(env, digest, job); }
  }

  return Response.json({ ok: true, status: job.status, dispatched, epochs }, { headers: CORS });
}

export async function handleEditPing(request, env, ctx) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: CORS });

  let body = {};
  try { body = await request.json(); } catch { return Response.json({ ok: false, reason: "bad JSON" }, { status: 400, headers: CORS }); }

  const { digest, siteObjectId, sender, domain, blobId, content_b64 } = body;
  const epochs = Math.min(Math.max(parseInt(body.epochs || MAX_EPOCHS, 10) || MAX_EPOCHS, 1), MAX_EPOCHS);

  if (!digest || typeof digest !== "string" || digest.length > 64) return Response.json({ ok: false, reason: "missing/bad digest" }, { status: 400, headers: CORS });
  if (!siteObjectId?.startsWith?.("0x")) return Response.json({ ok: false, reason: "missing/bad siteObjectId" }, { status: 400, headers: CORS });
  if (sender && !sender.startsWith?.("0x")) return Response.json({ ok: false, reason: "bad sender" }, { status: 400, headers: CORS });
  if (!blobId || typeof blobId !== "string" || blobId.length > 64) return Response.json({ ok: false, reason: "missing/bad blobId" }, { status: 400, headers: CORS });
  if (!content_b64 || typeof content_b64 !== "string") return Response.json({ ok: false, reason: "missing content" }, { status: 400, headers: CORS });
  if (content_b64.length > MAX_CONTENT_B64) return Response.json({ ok: false, reason: "content too large" }, { status: 413, headers: CORS });
  if (domain && !/^[a-z0-9-]{3,63}\.sui$/.test(domain)) return Response.json({ ok: false, reason: "bad domain" }, { status: 400, headers: CORS });

  const existing = await getJob(env, digest);
  if (existing) return Response.json({ ok: true, status: existing.status, reason: "already queued" }, { headers: CORS });

  let verdict;
  try { verdict = await verifyPaidEdit(env, { digest, siteObjectId, sender }); }
  catch (e) { return Response.json({ ok: false, reason: `verification error: ${String(e?.message || e)}` }, { status: 502, headers: CORS }); }
  if (!verdict.ok) return Response.json({ ok: false, reason: verdict.reason }, { status: 400, headers: CORS });

  const job = {
    status: "queued", kind: "edit", digest, siteObjectId,
    nftId: null, domain: domain ?? null, blob_id: blobId, epochs,
    fee_mist: verdict.feeMist, sender: verdict.sender,
    queued_at: Math.floor(Date.now() / 1000),
  };
  await env.WALOOGLE_KV.put(`publish:content:${digest}`, content_b64, { expirationTtl: 7 * 24 * 3600 });
  await putJob(env, digest, job);
  const q = await queueList(env);
  if (!q.includes(digest)) { q.push(digest); await queueSave(env, q); }

  let dispatched = false;
  if (env.GH_DISPATCH_TOKEN) {
    const gh = await fetch(`https://api.github.com/repos/${env.GH_REPO || "thesuitabs/waloogle-crawler"}/dispatches`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${env.GH_DISPATCH_TOKEN}`,
        "Accept": "application/vnd.github+json",
        "User-Agent": "waloogle-crawler-worker",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ event_type: "publish-store", client_payload: { digest } }),
    });
    dispatched = gh.status === 204;
    if (dispatched) { job.status = "dispatched"; await putJob(env, digest, job); }
  }

  return Response.json({ ok: true, status: job.status, dispatched, epochs }, { headers: CORS });
}

export async function handlePublishContent(env, digest) {
  const job = await getJob(env, digest);
  if (!job) return Response.json({ ok: false, reason: "unknown digest" }, { status: 404 });
  const content = await env.WALOOGLE_KV.get(`publish:content:${digest}`);
  if (!content) return Response.json({ ok: false, reason: "content expired" }, { status: 410 });
  let extra = [];
  if (Array.isArray(job.extra) && job.extra.length) {
    const raw = await env.WALOOGLE_KV.get(`publish:extra:${digest}`);
    if (raw) { try { extra = JSON.parse(raw); } catch {} }
  }
  return Response.json({
    ok: true, digest, content_b64: content,
    blob_id: job.blob_id, epochs: job.epochs, domain: job.domain, site_object_id: job.siteObjectId,
    extra, // [{ path, blobId, content_b64 }] — companions like /llms.txt, may be []
  });
}

export async function handlePublishReport(request, env) {
  let body = {};
  try { body = await request.json(); } catch { return new Response("Bad JSON", { status: 400 }); }
  const { digest } = body;
  if (!digest) return new Response("Missing digest", { status: 400 });
  const job = await getJob(env, digest);
  if (!job) return Response.json({ ok: false, reason: "unknown digest" }, { status: 404 });

  if (body.ok) {
    job.status = "stored";
    job.stored_blob_id = body.stored_blob_id ?? null;
    job.blob_matches = body.stored_blob_id ? body.stored_blob_id === job.blob_id : null;
    job.end_epoch = body.end_epoch ?? null;
    job.stored_at = Math.floor(Date.now() / 1000);
    const q = (await queueList(env)).filter((d) => d !== digest);
    await queueSave(env, q);
  } else {
    job.status = "failed";
    job.error = String(body.error || "unknown").slice(0, 500);
    job.failed_at = Math.floor(Date.now() / 1000);
    // stays in publish:queue → health flags it → ops heartbeat DMs Rob
  }
  await putJob(env, digest, job);
  return Response.json({ ok: true, status: job.status, blob_matches: job.blob_matches ?? null });
}

// ── health contribution (merged into /health by index.js) ────────────────────

export async function publishQueueHealth(env) {
  const now = Math.floor(Date.now() / 1000);
  const q = await queueList(env);
  let stuck = 0, failed = 0, oldest = null;
  for (const digest of q) {
    const job = await getJob(env, digest);
    if (!job) continue;
    const age = now - (job.queued_at || now);
    if (oldest == null || age > oldest) oldest = age;
    if (job.status === "failed") failed++;
    else if (age > STUCK_AFTER_S) stuck++;
  }
  return {
    pending_count: q.length,
    stuck_count: stuck,            // paid >10 min ago, still not stored
    failed_count: failed,
    oldest_pending_age_seconds: oldest,
    healthy: stuck === 0 && failed === 0,
  };
}
