# Waloogle — Deploy Instructions

## Live site
- **URL:** https://waloogle.wal.app
- **Site Object ID:** `0xd1acbdcc144e5407133ca3424018db7ef79f627957afd14399a3da9ef1835455`
- **SuiNS:** @waloogle (`0x96c5a02253b35d35e7e568043db4092d93e2d0903af42155ae243af36c1eb537`)
- **Wallet:** `0xce4be8bcc98ee6a8ffdf3da5b7ae9d6ab14f77f112a9df81e966903c19b4295f`

## Pre-deploy checklist

Before deploying, always run the crawl prep:

```bash
cd crawler
node scripts/prepare-deploy.js
```

This copies the latest `index.json` into `frontend/` so it deploys with the current index.

## Deploy command (via osascript)

```applescript
do shell script "export PATH=$PATH:/usr/local/bin && /opt/homebrew/bin/sui client switch --address 0xce4be8bcc98ee6a8ffdf3da5b7ae9d6ab14f77f112a9df81e966903c19b4295f && /usr/local/bin/site-builder update --epochs 10 /tmp/waloogle_site 0xd1acbdcc144e5407133ca3424018db7ef79f627957afd14399a3da9ef1835455 2>&1"
```

Symlink (recreate after reboot):
```applescript
do shell script "ln -sfn '/Users/robcawleyturtle/Desktop/Current Projects/SUI projects/Waloogle/frontend' /tmp/waloogle_site && echo OK"
```

## Full deploy workflow

### Index-only update (most common — no frontend changes)

```bash
cd crawler && bash run-crawl.sh
```

This crawls all sites, uploads `index.json` to Walrus, and calls `update_index()` on the
`WaloogleIndex` Sui object. The live site picks up the new index automatically on next load.
No frontend redeploy needed.

### Full redeploy (frontend HTML/JS/assets changed)

1. **Crawl + publish index:**
   ```bash
   cd crawler && bash run-crawl.sh
   ```

2. **Audit + prep bundled fallback:**
   ```bash
   node scripts/audit-frontend.js
   node scripts/prepare-deploy.js   # copies index.json → frontend/ as bundled fallback
   ```

3. **Deploy frontend to Walrus** — use the walrus-deploy Cowork skill, or:
   ```applescript
   do shell script "export PATH=$PATH:/usr/local/bin && /opt/homebrew/bin/sui client switch --address 0xce4be8bcc98ee6a8ffdf3da5b7ae9d6ab14f77f112a9df81e966903c19b4295f && /usr/local/bin/site-builder update --epochs 10 /tmp/waloogle_site 0xd1acbdcc144e5407133ca3424018db7ef79f627957afd14399a3da9ef1835455 2>&1"
   ```

> **Note:** The frontend reads the live index from Walrus on every load (via `WaloogleIndex`).
> The bundled `frontend/index.json` is only used as a fallback if on-chain/Walrus fetch fails.
