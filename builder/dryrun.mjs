import { SuiJsonRpcClient, getJsonRpcFullnodeUrl } from '@mysten/sui/jsonRpc';
import { suins } from '@mysten/suins';
import { toBase64 } from '@mysten/sui/utils';
import { quote, quoteEdit, checkAvailability, buildCheckoutTx, buildEditTx, TREASURY } from './builder-checkout.mjs';

const client = new SuiJsonRpcClient({ url: getJsonRpcFullnodeUrl('mainnet'), network: 'mainnet' }).$extend(suins());
const sc = client.suins;

function fakeBlobId() {
  return toBase64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}

if (process.argv.includes('--edit')) {
  const siteObjectId = process.env.SITE_OBJECT_ID || '0xd0f573b448b351088c78db11b065986dd6cae42a829ff8a59e80796802d86e94';
  const html = '<!doctype html><html><head><meta charset="utf-8"><title>Edit Dry Run</title></head><body>Waloogle Builder edit dry run</body></html>';
  const bytes = new TextEncoder().encode(html);
  const q = await quoteEdit();
  console.log('EDIT QUOTE:', JSON.stringify({
    suiUsd: q.suiUsd.toFixed(4), feeUsd: q.feeUsd,
    feeSui: q.feeSui.toFixed(4), feeMist: q.feeMist.toString(),
  }));
  const { tx } = buildEditTx({
    sender: TREASURY,
    siteObjectId,
    newResource: { path: '/index.html', blobId: fakeBlobId(), bytes, contentType: 'text/html; charset=utf-8' },
    feeMist: q.feeMist,
  });
  tx.setGasBudget(120_000_000);
  const bytes_ = await tx.build({ client });
  console.log('edit tx built, size:', bytes_.length);
  const res = await client.jsonRpc.dryRunTransactionBlock({ transactionBlock: toBase64(bytes_) });
  const eff = res.effects;
  console.log('EDIT DRY RUN STATUS:', eff.status.status, eff.status.error ?? '');
  console.log('gas used (MIST):', JSON.stringify(eff.gasUsed));
  for (const b of (res.balanceChanges ?? []).filter(b=>b.coinType.endsWith('::sui::SUI'))) {
    console.log('balance change:', b.owner.AddressOwner ?? JSON.stringify(b.owner), (Number(b.amount)/1e9).toFixed(4), 'SUI');
  }
  process.exit(eff.status.status === 'success' ? 0 : 1);
}

const domain = 'builder-dryrun-aooa-2026.sui';
console.log('available:', await checkAvailability(sc, domain));

const q = await quote(sc, domain, 1);
console.log('QUOTE:', JSON.stringify({
  suiUsd: q.suiUsd.toFixed(4), nameUsd: q.nameUsd, feeUsd: q.feeUsd, totalUsd: q.totalUsd,
  totalSui: q.totalSui.toFixed(3), feeMist: q.feeMist.toString(), nameMaxMist: q.nameMaxMist.toString()
}));

const html = '<!doctype html><html><head><meta charset="utf-8"><title>Dry Run</title></head><body>Waloogle Builder dry run</body></html>';
const bytes = new TextEncoder().encode(html);
// fake-but-valid blobId for the dry run (real one comes from walrus encode())
const blobId = fakeBlobId();

const sender = TREASURY; // has SUI; dry-run only, nothing executes
const { tx } = await buildCheckoutTx({
  suinsClient: sc, domain, years: 1, sender,
  siteName: 'Dry Run Page', description: 'Built with Waloogle Builder', link: null,
  resources: [{ path: '/index.html', blobId, bytes, contentType: 'text/html; charset=utf-8' }],
  feeMist: q.feeMist, nameMaxMist: q.nameMaxMist,
});
tx.setGasBudget(200_000_000);

const bytes_ = await tx.build({ client });
console.log('tx built, size:', bytes_.length);
const res = await client.jsonRpc.dryRunTransactionBlock({ transactionBlock: toBase64(bytes_) });
const eff = res.effects;
console.log('DRY RUN STATUS:', eff.status.status, eff.status.error ?? '');
console.log('gas used (MIST):', JSON.stringify(eff.gasUsed));
const created = (eff.created ?? []).length;
console.log('objects created:', created);
const bal = (res.balanceChanges ?? []).filter(b=>b.coinType.endsWith('::sui::SUI'));
for (const b of bal) console.log('balance change:', b.owner.AddressOwner ?? JSON.stringify(b.owner), (Number(b.amount)/1e9).toFixed(4), 'SUI');
