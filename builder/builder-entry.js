// Waloogle Builder SDK bundle entry — exposed as window.BuilderSDK
export { SuiJsonRpcClient, getJsonRpcFullnodeUrl } from '@mysten/sui/jsonRpc';
export { Transaction } from '@mysten/sui/transactions';
export { suins, SuinsClient, SuinsTransaction } from '@mysten/suins';
export { fromBase64, toBase64 } from '@mysten/sui/utils';
export * as checkout from './builder-checkout.mjs';

// Local blob-id computation (no chain, no relay) — wasm self-hosted next to build.html
import initWasm, { BlobEncoder } from '@mysten/walrus-wasm';
import { blobIdFromInt } from '@mysten/walrus';

let wasmReady = null;
export function initBlobEncoder(wasmUrl = '/walrus_wasm_bg.wasm') {
  if (!wasmReady) wasmReady = initWasm({ module_or_path: wasmUrl });
  return wasmReady;
}

const MAINNET_N_SHARDS = 1000;

/** content bytes → Walrus blobId (base64url), computed entirely client-side */
export async function computeBlobId(bytes, wasmUrl) {
  await initBlobEncoder(wasmUrl);
  const [blobIdBytes, , unencodedLength] = new BlobEncoder(MAINNET_N_SHARDS).compute_metadata(bytes);
  let v = 0n;
  const b = new Uint8Array(blobIdBytes);
  for (let i = b.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[i]);
  return { blobId: blobIdFromInt(v), unencodedLength };
}
