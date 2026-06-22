// Waloogle Builder — checkout module (Phase 1, session 1)
// One PTB: SuiNS .sui name registration (USD-priced, SUI-paid via Pyth)
//        + Waloogle publish fee → treasury
//        + Walrus Site object creation (resource map pointing at the user's blob)
// The blob itself is written via the Walrus upload-relay flow (writeBlobFlow);
// its register tx can host these calls, so the user sees ONE approval, then certify.
//
// Works in Node (dry-run) and in the browser bundle (window.BuilderSDK).

import { Transaction } from '@mysten/sui/transactions';
import { SuinsTransaction } from '@mysten/suins';
import { sha256 } from '@noble/hashes/sha2.js';
import { fromBase64 } from '@mysten/sui/utils';

// ---------------------------------------------------------------- constants

export const SITES_PACKAGE =
  '0x26eb7ee8688da02c5f671679524e379f0b837a12f1d1d799f255b7eea260ad27'; // mainnet walrus-sites
export const TREASURY =
  '0xce4be8bcc98ee6a8ffdf3da5b7ae9d6ab14f77f112a9df81e966903c19b4295f'; // absurdity wallet
export const SUI_USD_FEED =
  '0x23d7315113f5b1d3ba7a83604c44b94d79f4fd69af77f804fc7f920a6dc65744'; // Pyth SUI/USD
export const HERMES_URL =
  'https://hermes.pyth.network/v2/updates/price/latest?ids[]=' + SUI_USD_FEED;

// Pricing (locked 2026-06-10): $19 publish all-in. SuiNS takes ~$10/yr for the
// name inside the same PTB (oracle-enforced by their contract); our fee is the rest.
export const PUBLISH_FEE_USD = 9;
export const EDIT_FEE_USD = 3;
// Claim-your-site: name an EXISTING (already-deployed, anonymous) Walrus Site.
// No site creation, no blob storage — we only register a .sui name and point it
// at the customer's existing site object. Cheaper entry product for the ~4,185
// anonymous deployers already in the index. Headline "$12" = SuiNS name (~$10/yr,
// oracle-enforced) + this fee. Tune this one constant to move the margin.
export const CLAIM_FEE_USD = 2;
export const SLIPPAGE = 0.02; // 2% guard on maxAmount for the name payment

export const WALRUS_SITE_TYPE =
  '0x26eb7ee8688da02c5f671679524e379f0b837a12f1d1d799f255b7eea260ad27::site::Site';

// ------------------------------------------------------------- blob encoding
// (byte-exact against portal source — verified in Phase 0 spike)

/** u256 decimal string from little-endian bytes */
function leBytesToU256(bytes) {
  let v = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(bytes[i]);
  return v.toString();
}

/** Walrus blobId (base64url) → on-chain u256 blob_id */
export function blobIdToU256(blobIdB64url) {
  const b64 = blobIdB64url.replace(/-/g, '+').replace(/_/g, '/');
  return leBytesToU256(fromBase64(b64));
}

/** sha256(content) → on-chain u256 blob_hash */
export function blobHashU256(contentBytes) {
  return leBytesToU256(sha256(contentBytes));
}

// ------------------------------------------------------------------ pricing

/** Spot SUI/USD from Pyth Hermes (display + fee math; name price is oracle-enforced on-chain) */
export async function getSuiUsdPrice(fetchImpl = fetch) {
  const res = await fetchImpl(HERMES_URL);
  if (!res.ok) throw new Error('Hermes price fetch failed: ' + res.status);
  const data = await res.json();
  const p = data?.parsed?.[0]?.price;
  if (!p) throw new Error('Hermes returned no price');
  return Number(p.price) * Math.pow(10, p.expo); // e.g. 1.83 (USD per SUI)
}

/** name availability — SDK throws notExists for free names */
export async function checkAvailability(suinsClient, domain) {
  try {
    const rec = await suinsClient.getNameRecord(domain);
    return rec === null;
  } catch (e) {
    if (e?.code === 'notExists') return true;
    throw e;
  }
}

/**
 * Full quote for the checkout screen.
 * Returns USD + SUI figures; SUI figures are estimates (oracle moves), the
 * contract-side maxAmount guard caps what the name can actually cost.
 */
export async function quote(suinsClient, domain, years = 1, fetchImpl = fetch) {
  const [nameUsdRaw, suiUsd] = await Promise.all([
    suinsClient.calculatePrice({ name: domain, years, isRegistration: true }),
    getSuiUsdPrice(fetchImpl),
  ]);
  const nameUsd = nameUsdRaw / 1e6; // USDC 6dp base units
  const feeUsd = PUBLISH_FEE_USD;
  const totalUsd = nameUsd + feeUsd;
  const nameSui = nameUsd / suiUsd;
  const feeSui = feeUsd / suiUsd;
  return {
    suiUsd,
    nameUsd, feeUsd, totalUsd,
    nameSui, feeSui,
    totalSui: nameSui + feeSui,
    feeMist: BigInt(Math.ceil((feeSui) * 1e9)),
    nameMaxMist: BigInt(Math.ceil(nameSui * (1 + SLIPPAGE) * 1e9)),
  };
}

/**
 * Quote for claim-your-site (name an existing site).
 * Same shape as quote(), but our fee is CLAIM_FEE_USD instead of PUBLISH_FEE_USD,
 * and there is no site-creation cost. Total = SuiNS name + claim fee.
 */
export async function quoteClaim(suinsClient, domain, years = 1, fetchImpl = fetch) {
  const [nameUsdRaw, suiUsd] = await Promise.all([
    suinsClient.calculatePrice({ name: domain, years, isRegistration: true }),
    getSuiUsdPrice(fetchImpl),
  ]);
  const nameUsd = nameUsdRaw / 1e6;
  const feeUsd = CLAIM_FEE_USD;
  const totalUsd = nameUsd + feeUsd;
  const nameSui = nameUsd / suiUsd;
  const feeSui = feeUsd / suiUsd;
  return {
    suiUsd,
    nameUsd, feeUsd, totalUsd,
    nameSui, feeSui,
    totalSui: nameSui + feeSui,
    feeMist: BigInt(Math.ceil(feeSui * 1e9)),
    nameMaxMist: BigInt(Math.ceil(nameSui * (1 + SLIPPAGE) * 1e9)),
  };
}

/** Quote a paid edit/update in SUI MIST. */
export async function quoteEdit(fetchImpl = fetch) {
  const suiUsd = await getSuiUsdPrice(fetchImpl);
  const feeSui = EDIT_FEE_USD / suiUsd;
  return {
    suiUsd,
    feeUsd: EDIT_FEE_USD,
    feeSui,
    feeMist: BigInt(Math.ceil(feeSui * 1e9)),
  };
}

// ------------------------------------------------------------- PTB assembly

function optStr(tx, s) {
  return tx.pure.option('string', s ?? null);
}

function buildResource(tx, r) {
  const range = tx.moveCall({
    target: `${SITES_PACKAGE}::site::new_range_option`,
    arguments: [tx.pure.option('u64', null), tx.pure.option('u64', null)],
  });
  const resource = tx.moveCall({
    target: `${SITES_PACKAGE}::site::new_resource`,
    arguments: [
      tx.pure.string(r.path),
      tx.pure.u256(blobIdToU256(r.blobId)),
      tx.pure.u256(blobHashU256(r.bytes)),
      range,
    ],
  });
  tx.moveCall({
    target: `${SITES_PACKAGE}::site::add_header`,
    arguments: [resource, tx.pure.string('content-type'),
                tx.pure.string(r.contentType ?? 'text/html; charset=utf-8')],
  });
  tx.moveCall({
    target: `${SITES_PACKAGE}::site::add_header`,
    arguments: [resource, tx.pure.string('content-encoding'), tx.pure.string('identity')],
  });
  return resource;
}

function addResourceToSite(tx, site, r) {
  const resource = buildResource(tx, r);
  tx.moveCall({
    target: `${SITES_PACKAGE}::site::add_resource`,
    arguments: [site, resource],
  });
}

/**
 * Append the Walrus Site object creation to a tx.
 * resources: [{ path:'/index.html', blobId:'<b64url>', bytes:Uint8Array, contentType:'text/html; charset=utf-8' }]
 * Returns the site TransactionObjectArgument (before transfer).
 */
export function addSiteCreation(tx, { siteName, description, link, resources, owner }) {
  const metadata = tx.moveCall({
    target: `${SITES_PACKAGE}::metadata::new_metadata`,
    arguments: [
      optStr(tx, link ?? null),        // link
      optStr(tx, null),                // image_url
      optStr(tx, description ?? null), // description
      optStr(tx, null),                // project_url
      optStr(tx, 'Waloogle Builder'),  // creator
    ],
  });
  const site = tx.moveCall({
    target: `${SITES_PACKAGE}::site::new_site`,
    arguments: [tx.pure.string(siteName), metadata],
  });
  for (const r of resources) {
    addResourceToSite(tx, site, r);
  }
  tx.transferObjects([site], owner);
  return site;
}

/**
 * Build a one-approval paid edit transaction for an existing user-owned Site.
 * The tx pays the treasury, removes /index.html if present, then adds the new
 * Resource pointing at the browser-computed Walrus blob id/hash.
 */
export function buildEditTx({
  tx = new Transaction(),
  siteObjectId,
  newResource,
  feeMist,
  sender,
}) {
  if (!siteObjectId?.startsWith?.('0x')) throw new Error('Missing Site object id');
  if (!newResource?.path || !newResource?.blobId || !newResource?.bytes) {
    throw new Error('Missing replacement resource');
  }
  tx.setSenderIfNotSet(sender);

  const [feeCoin] = tx.splitCoins(tx.gas, [tx.pure.u64(feeMist)]);
  tx.transferObjects([feeCoin], TREASURY);

  const site = tx.object(siteObjectId);
  tx.moveCall({
    target: `${SITES_PACKAGE}::site::remove_resource_if_exists`,
    arguments: [site, tx.pure.string(newResource.path)],
  });
  addResourceToSite(tx, site, newResource);
  return { tx };
}

/**
 * Build checkout calls onto `tx` (pass the walrus flow.register() tx to get
 * a single approval, or a fresh Transaction for dry-runs).
 *
 * Tx1 (this): pyth update → suins register(name, SUI, oracle) → fee → site object → transfers
 * Tx2 (after upload, built by caller): walrus certify + setUserData(walrus_site_id = <site id from Tx1 effects>)
 */
export async function buildCheckoutTx({
  suinsClient,
  tx = new Transaction(),
  domain,            // 'alice.sui'
  years = 1,
  sender,            // user wallet address
  siteName,          // display name for the Site object
  description,
  link,
  resources,         // see addSiteCreation
  feeMist,           // from quote()
  nameMaxMist,       // from quote(); slippage guard
}) {
  tx.setSenderIfNotSet(sender);

  // 1. Pyth price update for SUI feed (SuiNS SDK appends the update calls)
  const coinConfig = suinsClient.config.coins.SUI;
  const [priceInfoObjectId] = await suinsClient.getPriceInfoObject(tx, coinConfig.feed);

  // 2. Register the .sui name. Pay from a FIXED split (nameMaxMist), not tx.gas:
  // a runtime-computed split from gas makes wallets flag the user's ENTIRE gas
  // coin as "potential outflow". A static split caps the wallet warning at the
  // slippage-guarded max; the unspent remainder is returned to the user below.
  const [namePayment] = tx.splitCoins(tx.gas, [tx.pure.u64(nameMaxMist)]);
  const suinsTx = new SuinsTransaction(suinsClient, tx);
  const nft = suinsTx.register({
    domain,
    years,
    coinConfig,
    coin: namePayment,
    maxAmount: nameMaxMist,
    priceInfoObjectId,
  });
  tx.transferObjects([namePayment], sender); // change from the name payment

  // 3. Waloogle publish fee → treasury
  const [feeCoin] = tx.splitCoins(tx.gas, [tx.pure.u64(feeMist)]);
  tx.transferObjects([feeCoin], TREASURY);

  // 4. The site object itself (owned by the user — the key selling point)
  addSiteCreation(tx, { siteName, description, link, resources, owner: sender });

  // 5. Point the name at the user + hand them the NFT
  suinsTx.setTargetAddress({ nft, address: sender });
  tx.transferObjects([nft], sender);

  return { tx, priceInfoObjectId };
}

/**
 * Tx2 helper: after Tx1 executes and the Site object id is known,
 * point the name's walrusSiteId at it (this is the ONLY field wal.app resolves).
 * Pass the walrus flow.certify() tx to combine into one approval.
 */
export function addSetWalrusSiteId(tx, { suinsClient, nftId, siteObjectId }) {
  const suinsTx = new SuinsTransaction(suinsClient, tx);
  suinsTx.setUserData({
    nft: nftId,
    key: 'walrus_site_id',
    value: siteObjectId,
  });
  return tx;
}

// ============================================================= claim-your-site
// Name an EXISTING, already-deployed Walrus Site that the connected wallet owns.
// These are the ~4,185 anonymous deployers in our index: they have a Site object
// but no .sui name, so wal.app can't serve them and our crawler can't read them.
// Naming the site makes it servable + indexable — a warm-funnel entry product.

/**
 * List the Walrus Site objects owned by `owner`.
 * Works with any client exposing getOwnedObjects (browser SuiJsonRpcClient or Node).
 * Returns [{ objectId, name, version, digest }]. `name` is the on-chain Site.name
 * field (may be empty); callers can show it as a label.
 */
export async function listOwnedSites(client, owner) {
  // Tolerate both client shapes: the new SuiJsonRpcClient exposes raw RPC under
  // `client.jsonRpc`, while some clients expose getOwnedObjects at the top level.
  const rpc = (typeof client?.getOwnedObjects === 'function') ? client
            : (typeof client?.jsonRpc?.getOwnedObjects === 'function') ? client.jsonRpc
            : client;
  const out = [];
  let cursor = null;
  do {
    const page = await rpc.getOwnedObjects({
      owner,
      filter: { StructType: WALRUS_SITE_TYPE },
      options: { showContent: true, showDisplay: true },
      cursor,
      limit: 50,
    });
    for (const item of (page?.data ?? [])) {
      const o = item.data;
      if (!o?.objectId) continue;
      const fields = o.content?.fields ?? {};
      out.push({
        objectId: o.objectId,
        name: fields.name ?? o.display?.data?.name ?? '',
        version: o.version,
        digest: o.digest,
      });
    }
    cursor = page?.hasNextPage ? page.nextCursor : null;
  } while (cursor);
  return out;
}

/**
 * Build the one-approval claim transaction.
 * Unlike buildCheckoutTx there is NO site creation and NO Tx2: the site already
 * exists on-chain, so we set walrus_site_id in the SAME tx.
 *
 * PTB: pyth update → suins register(name, SUI, oracle) → claim fee → treasury
 *      → setTargetAddress(nft, sender) → setUserData(nft, walrus_site_id = existing site)
 *      → transfer nft to sender
 */
export async function buildClaimTx({
  suinsClient,
  tx = new Transaction(),
  domain,            // 'alice.sui'
  years = 1,
  sender,            // user wallet address (must own siteObjectId in the UI flow)
  siteObjectId,      // existing Walrus Site object id to point the name at
  feeMist,           // from quoteClaim()
  nameMaxMist,       // from quoteClaim(); slippage guard
}) {
  if (!siteObjectId?.startsWith?.('0x')) throw new Error('Missing existing Site object id');
  tx.setSenderIfNotSet(sender);

  // 1. Pyth price update for the SUI feed (SuiNS SDK appends the update calls)
  const coinConfig = suinsClient.config.coins.SUI;
  const [priceInfoObjectId] = await suinsClient.getPriceInfoObject(tx, coinConfig.feed);

  // 2. Register the .sui name from a FIXED split (avoids the whole-gas-coin
  // outflow warning); unspent remainder returns to the user below.
  const [namePayment] = tx.splitCoins(tx.gas, [tx.pure.u64(nameMaxMist)]);
  const suinsTx = new SuinsTransaction(suinsClient, tx);
  const nft = suinsTx.register({
    domain,
    years,
    coinConfig,
    coin: namePayment,
    maxAmount: nameMaxMist,
    priceInfoObjectId,
  });
  tx.transferObjects([namePayment], sender); // change from the name payment

  // 3. Claim fee → treasury
  const [feeCoin] = tx.splitCoins(tx.gas, [tx.pure.u64(feeMist)]);
  tx.transferObjects([feeCoin], TREASURY);

  // 4. Point the name at the user AND at their existing site (the only field
  // wal.app resolves), then hand them the NFT.
  suinsTx.setTargetAddress({ nft, address: sender });
  suinsTx.setUserData({ nft, key: 'walrus_site_id', value: siteObjectId });
  tx.transferObjects([nft], sender);

  return { tx, priceInfoObjectId };
}
