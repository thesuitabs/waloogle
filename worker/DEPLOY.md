# Waloogle Crawler Worker — Deploy Guide

> ⚠️ **OUT OF DATE (as of 2026-06-10). Crawling no longer runs on this Worker.**
> The full crawl runs on **GitHub Actions** (`thesuitabs/waloogle-crawler` → `crawl.yml`):
> every 2 days at 06:00 UTC + `repository_dispatch: boost-crawl` + manual. The runner
> uploads the Walrus blob (paid by ops wallet `0xfcd1…0576`) and calls the Worker's
> `POST /index/update` to sign the on-chain `update_index`. The Worker only signs the
> index update and verifies boosts (`POST /boost-ping`) — it does **not** crawl.
>
> The `POST /crawl` path below is **dead** (no public mainnet Walrus publisher).
> Any old **cron-job.org** job hitting `POST /crawl` should be **deleted** in the
> cron-job.org dashboard. Sections 1–6 and "Change the crawl schedule" below are
> retained only for historical reference.

One-time setup, then the crawler runs itself daily.

---

## Prerequisites

- Cloudflare account (free plan is fine)
- Node.js ≥ 20 and npm installed
- `sui` CLI with the absurdity wallet configured

---

## 1. Install dependencies

```bash
cd worker
npm install
```

---

## 2. Authenticate with Cloudflare

```bash
npx wrangler login
```

---

## 3. Create the KV namespace

```bash
npx wrangler kv namespace create WALOOGLE_KV
```

Copy the `id` from the output and paste it into `wrangler.toml`:

```toml
[[kv_namespaces]]
binding = "WALOOGLE_KV"
id = "PASTE_ID_HERE"
```

---

## 4. Export and store the private key

Export the absurdity wallet private key:

```bash
/opt/homebrew/bin/sui keytool export \
  --key-identity 0xce4be8bcc98ee6a8ffdf3da5b7ae9d6ab14f77f112a9df81e966903c19b4295f
```

This prints a bech32 string like `suiprivkey1qqq...`

Store it as a Worker secret:

```bash
npx wrangler secret put SUI_PRIVATE_KEY
# Paste the suiprivkey1... string when prompted
```

---

## 5. (Optional) Set an auth token for manual HTTP triggers

```bash
npx wrangler secret put CF_AUTH_TOKEN
# Choose any random string — used to authenticate POST /crawl
```

---

## 6. Deploy

```bash
npx wrangler deploy
```

The worker is now live and will run automatically at 06:00 UTC daily.

---

## Manual trigger

To trigger a crawl immediately without waiting for the cron:

```bash
curl -X POST https://waloogle-crawler.<your-subdomain>.workers.dev/crawl \
  -H "Authorization: Bearer <your-CF_AUTH_TOKEN>"
```

---

## Check last run status

```bash
curl https://waloogle-crawler.<your-subdomain>.workers.dev/
```

Returns JSON with the last run timestamp, site counts, blob ID, and tx digest.

Or via wrangler:

```bash
npx wrangler kv key get --binding WALOOGLE_KV "crawler:last_run"
```

---

## View live logs

```bash
npm run tail
# or
npx wrangler tail
```

---

## Change the crawl schedule

Edit `wrangler.toml`:

```toml
[triggers]
crons = ["0 6 * * *"]     # daily at 06:00 UTC (default)
# crons = ["0 */12 * * *"] # twice daily
# crons = ["0 6 * * 1"]   # weekly, Monday
```

Then redeploy: `npx wrangler deploy`

---

## What the worker does on each run

1. Loads previous state from KV (content hashes per site)
2. Fetches active boosts from the WaloogleBoost contract
3. Enumerates all Walrus sites via Sui GraphQL (~5,000+ objects)
4. Crawls each named site via `https://<name>.wal.app` (8 concurrent)
5. Skips unchanged sites (hash match) — only re-fetches what changed
6. Uploads the new `index.json` to Walrus
7. Calls `update_index()` on the WaloogleIndex Sui object
8. Saves updated state and last-run stats to KV

---

## Notes

- The `SUI_PRIVATE_KEY` secret never leaves Cloudflare's encrypted secret store.
  It is only used at runtime inside the Worker to sign the `update_index` transaction.
- The local `run-crawl.sh` still works for manual/emergency runs.
- After deploying the Worker, you can stop running `run-crawl.sh` manually.
