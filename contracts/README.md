# Waloogle — Move package (`waloogle`)

On-chain index registry for the Waloogle search engine: site records, boosts, and
the admin surface the crawler writes through. One module: `waloogle`.

## Build & test

```bash
cd Waloogle/contracts
sui move build
sui move test
```

Note: this package lives in the **Waloogle repo** (its own git), so it is NOT covered
by the estate-root `move-test.yml` CI (residual noted in
`docs/plans/ESTATE_HARDENING_ROADMAP.md`).

## Mainnet deployment

| Object | ID |
|---|---|
| **Package** | `0x5909888b4a96e7ff866abfb14b71c920c56589ec3147c7e2c27a4a952668df4f` |
| WaloogleIndex (shared) | `0x3edf08ccba1ac0c8cb7700b3db20957ffb7cca97f3f5940ba95a42d7c3d3c990` |
| AdminCap | `0x974561225dddb83d87c582b63d105da59d8ec0cc0be6ad1363d2b5295a04c689` |
| UpgradeCap | `0x4d1a9e0cac2f6404bed386b7146374d70e0fbc27bf1c62c8a4958e3f76d25006` |

Crawler + index automation: `../crawler/` (deployed via GH Actions in
`thesuitabs/waloogle-crawler`). Ops wallet for index writes:
`0xfcd1d9e8…0576`. More in `../README.md` and `../CONTEXT.md`.
