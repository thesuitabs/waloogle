# Waloogle Contract — Deploy Runbook

## Testnet deploy

```bash
cd contracts
sui client switch --env testnet
sui move build --path . --build-env testnet
sui move test --path . --build-env testnet
sui client publish --gas-budget 100000000 --json 2>&1 | tee publish-testnet.json
```

Extract from output:
```bash
# Package ID — look for "packageId" in objectChanges
# WaloogleIndex — objectType ending in ::waloogle::WaloogleIndex
# AdminCap — objectType ending in ::waloogle::AdminCap
python3 -c "
import json,sys
d=json.load(sys.stdin)
for ch in d.get('objectChanges',[]):
    t=ch.get('type','')
    ot=ch.get('objectType','')
    if t=='published': print('PACKAGE_ID:', ch['packageId'])
    if 'WaloogleIndex' in ot: print('WALOOGLE_INDEX_ID:', ch['objectId'])
    if 'AdminCap' in ot: print('ADMIN_CAP_ID:', ch['objectId'])
" < publish-testnet.json
```

## Mainnet deploy

```bash
sui client switch --env mainnet
sui move build --path . --build-env mainnet
sui client publish --gas-budget 200000000 --json 2>&1 | tee publish-mainnet.json
```

## After deploy — record IDs in Published.toml

```toml
[published.mainnet]
chain-id = "35834a8a"
published-at = "0x<PACKAGE_ID>"
original-id = "0x<PACKAGE_ID>"
version = 1

[published.testnet]
chain-id = "4c78adac"
published-at = "0x<PACKAGE_ID>"
...
```

## After deploy — add to crawler config

Add to `crawler/crawl.js` (or a config file):
```js
const WALOOGLE_PACKAGE_ID = "0x<PACKAGE_ID>";
const WALOOGLE_INDEX_ID   = "0x<WALOOGLE_INDEX_ID>";
```

The crawler uses `update_index()` with the AdminCap to write the new blob ID after each crawl.

## After deploy — add to frontend config

Add to `frontend/index.html`:
```js
const WALOOGLE_INDEX_ID = "0x<WALOOGLE_INDEX_ID>";
// Frontend reads index_blob_id from WaloogleIndex, fetches blob from Walrus aggregator
```

## Boost pricing

| Duration          | SUI   |
|-------------------|-------|
| 1 epoch (~2 days) | 1 SUI |
| 10 epochs         | 10 SUI|
| 15 epochs         | 15 SUI|
| 30 epochs         | 30 SUI|

All payments go to: `0xce4be8bcc98ee6a8ffdf3da5b7ae9d6ab14f77f112a9df81e966903c19b4295f`
