/**
 * Walrus storage auto-renewal — extends expiring treasury-owned blobs.
 *
 * Policy (Rob, 2026-06-10): blobs with <= STORAGE_EXTEND_THRESHOLD (5) epochs
 * remaining are extended by STORAGE_EXTEND_BY (26) epochs, capped at
 * current_epoch + MAX_EPOCHS_AHEAD (53). Per-run WAL spend is capped by
 * STORAGE_MAX_WAL_PER_RUN (default 20 WAL); the tx is dry-run first and
 * aborted if the projected spend exceeds the cap.
 *
 * Signs with the same SUI_PRIVATE_KEY (treasury) this Worker already uses for
 * update_index. HARD SCOPE: the only Move call ever built here is
 * system::extend_blob — storage purchase for already-owned blobs. Never
 * transfers, never trades.
 *
 * Design doc: docs/plans/STORAGE_RENEWAL_PIPELINE.md
 */

import { SuiClient }           from "@mysten/sui/client";
import { Ed25519Keypair }      from "@mysten/sui/keypairs/ed25519";
import { Transaction }         from "@mysten/sui/transactions";
import { decodeSuiPrivateKey } from "@mysten/sui/cryptography";

// Mainnet Walrus System object (verified vs MystenLabs/walrus setup/client_config_mainnet.yaml 2026-06-10)
const DEFAULT_SYSTEM_OBJECT = "0x2134d52768ea07e8c43570ef975eb3e4c27a39fa6396bef985b5abc58d03ddd2";
const MAX_EPOCHS_AHEAD = 53;
const FROST_PER_WAL = 1_000_000_000; // WAL has 9 decimals

export const KV_LAST_EXTEND_KEY = "storage:last_extend";

function cfg(env) {
  return {
    systemObject: env.WALRUS_SYSTEM_OBJECT || DEFAULT_SYSTEM_OBJECT,
    threshold:    parseInt(env.STORAGE_EXTEND_THRESHOLD) || 5,
    extendBy:     parseInt(env.STORAGE_EXTEND_BY) || 26,
    maxWalPerRun: parseFloat(env.STORAGE_MAX_WAL_PER_RUN) || 20,
    rpc:          env.SUI_RPC || "https://fullnode.mainnet.sui.io:443",
  };
}

async function rpc(url, method, params) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(20_000),
  });
  const json = await r.json();
  if (json.error) throw new Error(`RPC ${method}: ${json.error.message}`);
  return json.result;
}

function treasuryAddress(env) {
  const { secretKey } = decodeSuiPrivateKey(env.SUI_PRIVATE_KEY);
  return Ed25519Keypair.fromSecretKey(secretKey).getPublicKey().toSuiAddress();
}

/**
 * Read the Walrus System object: original package (from the object type — type
 * tags always use the original publish ID) and current package (from the
 * package_id field — updated on contract upgrades, so extend_blob is always
 * called against the live package version).
 */
async function getWalrusSystem(env) {
  const c = cfg(env);
  const obj = await rpc(c.rpc, "sui_getObject", [
    c.systemObject,
    { showType: true, showContent: true },
  ]);
  const type = obj?.data?.type; // "0x<orig>::system::System"
  if (!type) throw new Error("Could not read Walrus System object type");
  const origPkg = type.split("::")[0];
  const currentPkg = obj?.data?.content?.fields?.package_id;
  if (!currentPkg) throw new Error("Could not read Walrus System package_id");
  const version = obj?.data?.content?.fields?.version;

  // Current epoch lives in the system-state-inner dynamic field (name = version).
  const inner = await rpc(c.rpc, "suix_getDynamicFieldObject", [
    c.systemObject,
    { type: "u64", value: String(version) },
  ]);
  const epoch = findEpoch(inner?.data?.content?.fields);
  if (epoch == null) throw new Error("Could not determine current Walrus epoch");
  return { origPkg, currentPkg, epoch, blobType: `${origPkg}::blob::Blob` };
}

// Defensive deep search for the committee epoch in SystemStateInner JSON.
function findEpoch(node, depth = 0) {
  if (!node || typeof node !== "object" || depth > 6) return null;
  if (typeof node.epoch === "number") return node.epoch;
  if (typeof node.epoch === "string" && /^\d+$/.test(node.epoch)) return parseInt(node.epoch, 10);
  for (const v of Object.values(node)) {
    const found = findEpoch(v, depth + 1);
    if (found != null) return found;
  }
  return null;
}

/** Paginate all Blob objects owned by the treasury wallet. */
async function listOwnedBlobs(env, blobType, owner) {
  const c = cfg(env);
  const blobs = [];
  let cursor = null;
  do {
    const page = await rpc(c.rpc, "suix_getOwnedObjects", [
      owner,
      { filter: { StructType: blobType }, options: { showContent: true } },
      cursor,
      50,
    ]);
    for (const item of page?.data ?? []) {
      const f = item?.data?.content?.fields;
      if (!f) continue;
      const end = parseInt(f?.storage?.fields?.end_epoch, 10);
      if (Number.isNaN(end)) continue;
      blobs.push({
        object_id:    item.data.objectId,
        blob_id:      f.blob_id,
        size:         Number(f.size) || 0,
        deletable:    !!f.deletable,
        end_epoch:    end,
        // certified_epoch is Option<u32>: a value when certified, null/absent when
        // the blob was registered but the store never completed. Uncertified blobs
        // CANNOT be extended (system::extend_blob aborts at assert_certified_not_expired).
        certified:    f.certified_epoch !== null && f.certified_epoch !== undefined,
        storage_size: Number(f?.storage?.fields?.storage_size) || 0,
      });
    }
    cursor = page?.hasNextPage ? page.nextCursor : null;
  } while (cursor);
  return blobs;
}

/** WAL balance + the largest WAL coin object (used as payment). */
async function getWal(env, owner) {
  const c = cfg(env);
  const balances = await rpc(c.rpc, "suix_getAllBalances", [owner]);
  const wal = (balances ?? []).find((b) => b.coinType.endsWith("::wal::WAL"));
  if (!wal) return { walType: null, balanceFrost: 0, biggestCoin: null };
  let biggest = null;
  let cursor = null;
  do {
    const page = await rpc(c.rpc, "suix_getCoins", [owner, wal.coinType, cursor, 50]);
    for (const coin of page?.data ?? []) {
      if (!biggest || BigInt(coin.balance) > BigInt(biggest.balance)) biggest = coin;
    }
    cursor = page?.hasNextPage ? page.nextCursor : null;
  } while (cursor);
  return { walType: wal.coinType, balanceFrost: Number(wal.totalBalance), biggestCoin: biggest };
}

function expiringBlobs(blobs, epoch, threshold) {
  return blobs
    .filter((b) => b.certified)          // uncertified (incomplete) blobs can't be extended — skip, else they abort the whole batch
    .filter((b) => b.end_epoch > epoch)  // not already expired (can't extend those)
    .filter((b) => b.end_epoch - epoch <= threshold)
    .map((b) => ({ ...b, remaining: b.end_epoch - epoch }))
    .sort((a, b) => a.end_epoch - b.end_epoch);
}

export async function buildStorageStatus(env) {
  const sys = await getWalrusSystem(env);
  const owner = treasuryAddress(env);
  const [blobs, wal, lastExtendJson] = await Promise.all([
    listOwnedBlobs(env, sys.blobType, owner),
    getWal(env, owner),
    env.WALOOGLE_KV.get(KV_LAST_EXTEND_KEY),
  ]);
  const c = cfg(env);
  const expiring = expiringBlobs(blobs, sys.epoch, c.threshold);
  const live = blobs.filter((b) => b.end_epoch > sys.epoch);
  return {
    ok: true,
    wallet: owner,
    current_epoch: sys.epoch,
    walrus_package: sys.currentPkg,
    policy: { threshold_epochs: c.threshold, extend_by_epochs: c.extendBy, max_wal_per_run: c.maxWalPerRun },
    blob_count: blobs.length,
    live_blob_count: live.length,
    soonest_end_epoch: live.length ? Math.min(...live.map((b) => b.end_epoch)) : null,
    wal_balance: wal.balanceFrost / FROST_PER_WAL,
    expiring_count: expiring.length,
    expiring,
    last_extend: lastExtendJson ? JSON.parse(lastExtendJson) : null,
  };
}

export async function runStorageExtend(env, { dryRun = false } = {}) {
  const c = cfg(env);
  const sys = await getWalrusSystem(env);
  const owner = treasuryAddress(env);
  const blobs = await listOwnedBlobs(env, sys.blobType, owner);
  const targets = expiringBlobs(blobs, sys.epoch, c.threshold)
    .map((b) => ({
      ...b,
      // extend by policy amount, capped at the protocol max end epoch
      extend_by: Math.min(c.extendBy, sys.epoch + MAX_EPOCHS_AHEAD - b.end_epoch),
    }))
    .filter((b) => b.extend_by > 0);

  if (targets.length === 0) {
    return { ok: true, extended: [], message: "Nothing within threshold — no extension needed", current_epoch: sys.epoch };
  }

  const wal = await getWal(env, owner);
  if (!wal.biggestCoin) {
    return { ok: false, needs_rob: true, error: "Treasury holds no WAL — top up WAL to enable storage renewal", targets };
  }

  const { secretKey } = decodeSuiPrivateKey(env.SUI_PRIVATE_KEY);
  const keypair = Ed25519Keypair.fromSecretKey(secretKey);
  const client = new SuiClient({ url: c.rpc });

  const tx = new Transaction();
  tx.setSender(owner);
  const payment = tx.object(wal.biggestCoin.coinObjectId);
  for (const b of targets) {
    tx.moveCall({
      target: `${sys.currentPkg}::system::extend_blob`,
      arguments: [
        tx.object(c.systemObject),
        tx.object(b.object_id),
        tx.pure.u32(b.extend_by),
        payment,
      ],
    });
  }

  // Dry-run guard: projected WAL spend must stay under the per-run cap.
  const built = await tx.build({ client });
  const dry = await client.dryRunTransactionBlock({ transactionBlock: built });
  if (dry?.effects?.status?.status !== "success") {
    return { ok: false, needs_rob: true, error: `Dry run failed: ${dry?.effects?.status?.error || "unknown"}`, targets };
  }
  const walChange = (dry.balanceChanges ?? []).find(
    (ch) => ch.coinType.endsWith("::wal::WAL") && ch.owner?.AddressOwner === owner,
  );
  const spendFrost = walChange ? -Number(walChange.amount) : 0;
  const spendWal = spendFrost / FROST_PER_WAL;
  if (spendWal > c.maxWalPerRun) {
    return {
      ok: false, needs_rob: true,
      error: `Projected spend ${spendWal.toFixed(3)} WAL exceeds per-run cap ${c.maxWalPerRun} WAL — raise STORAGE_MAX_WAL_PER_RUN or extend manually`,
      projected_wal_spend: spendWal, targets,
    };
  }
  if (dryRun) {
    return { ok: true, dry_run: true, projected_wal_spend: spendWal, would_extend: targets, current_epoch: sys.epoch };
  }

  const result = await client.signAndExecuteTransaction({
    signer: keypair,
    transaction: tx,
    options: { showEffects: true, showBalanceChanges: true },
  });
  await client.waitForTransaction({ digest: result.digest });
  const ok = result?.effects?.status?.status === "success";

  const receipt = {
    timestamp: Math.floor(Date.now() / 1000),
    reported_at: new Date().toISOString(),
    ok,
    digest: result.digest,
    current_epoch: sys.epoch,
    extended: targets.map((b) => ({ object_id: b.object_id, blob_id: b.blob_id, from: b.end_epoch, to: b.end_epoch + b.extend_by })),
    wal_spent: spendWal,
    error: ok ? null : (result?.effects?.status?.error || "execution failed"),
  };
  await env.WALOOGLE_KV.put(KV_LAST_EXTEND_KEY, JSON.stringify(receipt));
  return { ...receipt, needs_rob: !ok };
}
