# Codex Brief — Waloogle Builder: fix Game template + expand per-template design options

_2026-06-11. Owner: Rob. Reviewer/deployer: Claude (do NOT deploy — hand back when done)._

> **STATUS: this brief's tasks are DONE + LIVE.** build.html has since gained (preserve these in any future pass): (1) **responsive generated-template CSS** (clamp headings, min-width:0, overflow-wrap, per-template mobile media queries); (2) a pure deterministic **`generateLlms(f)`** that is published as a **`/llms.txt` companion resource** — the publish flow passes **two resources** (`/index.html` + `/llms.txt`) in the one checkout PTB and sends `extra:[{path,blobId,content_b64}]` to `/publish-ping`; (3) the SDK tag is the **relative** `src="builder-sdk.js"` (never `/builder-sdk.js` — 404s over file://). Treat `generateLlms` like the other generators: keep it pure/deterministic, escape nothing (it's plain text served `text/plain`). Latest log: `docs/plans/WALOOGLE_BUILDER_PLAN.md` Session 7.

## What this is

The Waloogle Builder (`Waloogle/frontend/build.html`) lets a customer publish a one-page
Walrus site for $19 in SUI: fill a template → live preview → register a real `.sui` name +
pay + mint a Site object in one wallet transaction → our backend stores the page blob.
**The payment/fulfilment pipeline is live and proven with real money** (first publish:
https://walbulder.wal.app). Your job touches ONLY the template/design layer.

## Files you may touch

| File | What |
|---|---|
| `Waloogle/frontend/build.html` | The whole app: form, schema-driven template engine, 5 page generators, style system, wallet+checkout. **Your main file.** |

## Files you must NOT touch (flag if you think they need changes)

- `Waloogle/frontend/builder-sdk.js` + `walrus_wasm_bg.wasm` (built SDK bundle; rebuild only via `Waloogle/builder/build-sdk.sh`)
- `Waloogle/builder/builder-checkout.mjs` (payment PTB construction — battle-tested)
- `Waloogle/worker/**`, `Waloogle/crawler/**` (live backend)
- Inside build.html: everything from `// ── Wallet (wallet-standard…` down to the end of
  `publish()` — this code survived real-money QA and encodes hard-won wallet bug fixes
  (Slush returns BCS effects → we confirm via RPC; CoinWithBalance intents need
  `Transaction.from(await tx.build({client}))`; fixed-amount coin splits). Leave it byte-identical.

## How to run locally

```bash
cd "Waloogle/frontend" && python3 -m http.server 8765
# open http://localhost:8765/build.html in a browser with a Sui wallet (Brave+Slush)
# Wallet/publish needs real money — DO NOT publish. Everything else testable free.
```

## Hard invariants (breaking any of these breaks production)

1. **Generators are pure functions.** `generatePage(getFields())` must produce identical
   bytes for identical form state — the byte hash is committed on-chain at payment and the
   backend stores exactly these bytes. No `Date.now()`, no `Math.random()`, no async, no
   ordering instability in generated output.
2. **One self-contained HTML file per published page.** Images = data-URIs (the existing
   `compressFile()` canvas pipeline). Only allowed external references in generated pages:
   Google Fonts, Sui fullnode RPC, `api-sui.cetus.zone`. No CDN JS, no frameworks.
3. **Page size ≤ `MAX_PAGE_BYTES` (1.4MB).** Keep the live size meter (`updateSizeNote`)
   accurate after your changes.
4. **Escape ALL user input** in generated pages via the existing `esc()` — check every new
   interpolation site. Test with `<script>alert(1)</script>` in every field.
5. **build.html stays a single file**, plain JS, no build step, loads only `/builder-sdk.js`.
6. Keep `meta name="generator"`, `walrus:built-with`, `walrus:template`, JSON-LD, and the
   footer credit in every generated page (the index/agent layer depends on them).
7. Coin pages keep the DYOR line and the price script's graceful fallbacks
   ("no liquidity route yet" / "price unavailable").

## Task 1 —  Game template delate and replace with newsletter or blog template

Make it easy to add text and images and other things a blogger might like

## Task 2 — Expand per-template design options

Goal: each template should feel customisable enough that two customers using the same
template get visibly different sites. Extend the existing style system — do not replace it.

### Architecture (follow this)

- Global style state lives in `style = { font, bg, accent, bgColor, fx[] }` and is rendered
  by `syncStylePanel()`. Add a per-template extension: `TEMPLATES[id].styleFields` — an
  array of extra style controls (same select/chips UI patterns), stored into
  `style.tpl = { ... }`, with defaults in `TEMPLATES[id].defaults`.
- Generators read `f.style.tpl?.<key>` with safe fallbacks so old defaults still render.

### Options to add — all templates (global panel)

- **Layout width**: narrow / regular / wide.
- **Corner radius**: sharp / soft / round (drives `--radius` used by cards, buttons, images).
- **Button & link style**: filled / outline / pill.
- **Heading size**: normal / large / huge.
- **Text alignment**: centered / left.
- **More background options**: 2-colour custom gradient (second colour picker), diagonal
  stripes, dot grid, starfield (pure CSS), image background (reuse the upload+compress
  pipeline, with a darken overlay slider so text stays readable).
- **More effects**: gradient text on headings, soft card shadows, hover-lift strength,
  section divider style (line / glow line / none).
- **More fonts**: add ~6 pairings (suggestions: Sora, Outfit, DM Serif Display + DM Sans,
  JetBrains Mono, Unbounded, Caveat accents). Keep the `FONTS` array format.

### Per-template options (`styleFields`)

- **Profile**: avatar shape (circle/rounded/hexagon); links as list / 2-col grid / icon row.
- **Coin**: price box style (big number / ticker-tape banner / minimal inline); show/hide
  stats row; optional "chart" link slot (GeckoTerminal/Birdeye URL field); background
  ticker watermark toggle (giant faded $TICKER behind content).
- **Project**: banner height (S/M/L); milestone style (diamond list / numbered / progress
  checkmarks with `[x]`/`[ ]` parsing); support box placement (top/bottom); optional
  progress bar (raised-so-far text field + % of goal, display only).
- **Portfolio**: grid style (masonry columns / uniform squares / single large column);
  image captions (optional text per image — extend the gallery state to
  `{uri, caption}` objects, migrate reads); light/dark gallery frames.
- **Game**: cover layout (full-bleed hero / boxed card); screenshot strip vs grid;
  optional embedded iframe of `playurl` behind a click-to-load poster (`sandbox`ed,
  document the risk in a code comment); CRT scanline effect toggle.

### UX polish while you're in there

- Template switch should preserve shared fields (name/tag/bio/links/socials) — it does;
  also preserve uploaded images where the key matches.
- Style panel: group into "Layout / Colour / Type / Effects" with small section labels.
- A "🎲 surprise me" button that randomises style (but NOT content) — pure fun, high demo value.

## QA bar before handback (run all of it)

1. **Node generator harness** — extend `/tmp`-style harness into a committed file
   `Waloogle/builder/test-generators.mjs`: stub DOM, eval the inline script, generate every
   template × every layout/background/effect combination (or a representative matrix),
   assert: starts `<!doctype html>`, ends `</html>`, contains required meta, **no unescaped
   `<script>alert` from hostile field values**, byte-deterministic across two runs.
2. `npx esbuild <extracted inline script> --outfile=/dev/null` parses clean.
3. Browser pass: every template renders in the preview, console clean, image upload +
   remove works, size meter sane, form switching loses nothing.
4. Do NOT publish, do NOT deploy, do NOT touch the worker. List every changed file in your
   handback note plus anything you wanted to change but couldn't.

## Handback

Leave changes in the working tree (no deploy). Claude will: re-run the harness, diff the
protected sections (wallet/checkout must be untouched), browser-check, then stage for
Rob's deploy decision.
