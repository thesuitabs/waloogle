// Mainnet dry-run for claim-your-site (no spend — devInspect/dryRun only).
// Run on the Mac (sandbox blocks mainnet RPC):
//   node dryrun-claim.mjs
// Optional: SITE_OBJECT_ID=0x... CLAIM_DOMAIN=somename.sui node dryrun-claim.mjs
import { SuiJsonRpcClient, getJsonRpcFullnodeUrl } from '@mysten/sui/jsonRpc';
import { suins } from '@mysten/suins';
import { toBase64 } from '@mysten/sui/utils';
import { quoteClaim, checkAvailability, buildClaimTx, listOwnedSites, TREASURY } from './builder-checkout.mjs';

const client = new SuiJsonRpcClient({ url: getJsonRpcFullnodeUrl('mainnet'), network: 'mainnet' }).$extend(suins());
const sc = client.suins;

// An existing Walrus Site object to point the name at. Default: the walbulder
// site (treasury-owned). Dry-run never executes, so re-naming it is harmless.
const siteObjectId = process.env.SITE_OBJECT_ID || '0xd0f573b448b351088c78db11b065986dd6cae42a829ff8a59e80796802d86e94';
const domain = process.env.CLAIM_DOMAIN || 'claim-dryrun-aooa-2026.sui';
const sender = TREASURY;

console.log('— listOwnedSites(treasury) sanity —');
try {
  const sites = await listOwnedSites(client, sender);
  console.log(`treasury owns ${sites.length} Walrus site object(s)`);
  for (const s of sites.slice(0, 5)) console.log('  •', s.objectId, JSON.stringify(s.name));
} catch (e) { console.log('listOwnedSites error:', e.message); }

console.log('\n— quote + availability —');
console.log('available:', await checkAvailability(sc, domain));
const q = await quoteClaim(sc, domain, 1);
console.log('CLAIM QUOTE:', JSON.stringify({
  suiUsd: q.suiUsd.toFixed(4), nameUsd: q.nameUsd, feeUsd: q.feeUsd, totalUsd: q.totalUsd,
  totalSui: q.totalSui.toFixed(3), feeMist: q.feeMist.toString(), nameMaxMist: q.nameMaxMist.toString(),
}));

console.log('\n— build + dry-run claim tx —');
const { tx } = await buildClaimTx({
  suinsClient: sc, domain, years: 1, sender, siteObjectId,
  feeMist: q.feeMist, nameMaxMist: q.nameMaxMist,
});
tx.setGasBudget(150_000_000);
const built = await tx.build({ client });
console.log('tx built, size:', built.length);
const res = await client.jsonRpc.dryRunTransactionBlock({ transactionBlock: toBase64(built) });
const eff = res.effects;
console.log('DRY RUN STATUS:', eff.status.status, eff.status.error ?? '');
console.log('gas used (MIST):', JSON.stringify(eff.gasUsed));
console.log('objects created:', (eff.created ?? []).length);
const treasuryGain = (res.balanceChanges ?? [])
  .filter(b => b.coinType.endsWith('::sui::SUI') && (b.owner.AddressOwner ?? '').toLowerCase() === TREASURY.toLowerCase())
  .reduce((a, b) => a + Number(b.amount), 0) / 1e9;
console.log('treasury net SUI change:', treasuryGain.toFixed(4), '(fee minus, since sender==treasury in this dry-run)');
for (const b of (res.balanceChanges ?? []).filter(b => b.coinType.endsWith('::sui::SUI'))) {
  console.log('  balance change:', b.owner.AddressOwner ?? JSON.stringify(b.owner), (Number(b.amount) / 1e9).toFixed(4), 'SUI');
}
process.exit(eff.status.status === 'success' ? 0 : 1);
