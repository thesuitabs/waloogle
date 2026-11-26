import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { TextEncoder } from "node:util";

const root = path.resolve(import.meta.dirname, "..");
const html = fs.readFileSync(path.join(root, "frontend", "build.html"), "utf8");
const start = html.indexOf("<script>\n// \u2500\u2500 Config");
const walletMarker = html.indexOf("// \u2500\u2500 Wallet (wallet-standard; survives late injection)");
if (start === -1 || walletMarker === -1 || walletMarker <= start) {
  throw new Error("Could not locate inline generator script.");
}

const preWalletScript = html.slice(start + "<script>\n".length, walletMarker);
const context = vm.createContext({
  console,
  TextEncoder,
  BuilderSDK: {
    SuiJsonRpcClient: class {
      $extend() { return { suins:{}, jsonRpc:{} }; }
    },
    getJsonRpcFullnodeUrl: () => "https://fullnode.mainnet.sui.io",
    Transaction: class {},
    suins: () => ({}),
    computeBlobId: () => ({}),
    checkout: {},
    toBase64: () => "",
  },
});

vm.runInContext(`${preWalletScript}
globalThis.__api = { TEMPLATES, BGS, FX, LAYOUTS, RADII, BUTTONS, HEADINGS, ALIGNS, HOVERS, DIVIDERS, generatePage, generateLlms, styleWithDefaults };
`, context, { filename:"build.html.inline.js" });

const {
  TEMPLATES, BGS, FX, LAYOUTS, RADII, BUTTONS, HEADINGS, ALIGNS, HOVERS, DIVIDERS,
  generatePage, generateLlms, styleWithDefaults,
} = context.__api;

const hostile = `<script>alert(1)</script>"'&`;
const tinyImage = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2w==";

function templateFields(template) {
  const base = {
    template,
    name: hostile,
    tag: hostile,
    bio: hostile,
    ticker: "BAD",
    cointype: hostile,
    supply: hostile,
    charturl: hostile,
    goal: hostile,
    raised: hostile,
    progresspct: "42",
    wallet: hostile,
    milestones: `[x] ${hostile}\n[ ] ${hostile}`,
    author: hostile,
    issue: hostile,
    signup: hostile,
    pullquote: hostile,
    posts: `${hostile} — ${hostile}\nSecond post — ${hostile}`,
    avatar: tinyImage,
    banner: tinyImage,
    gallery: [
      { uri:tinyImage, caption:hostile },
      { uri:tinyImage, caption:"caption two" },
    ],
    links: [{ label:hostile, url:hostile }],
    socials: [{ id:"x", url:hostile }],
    suiname: "evil-test",
  };
  for (const field of TEMPLATES[template].fields) {
    if (field.type === "text" || field.type === "textarea") base[field.k] ||= hostile;
  }
  return base;
}

function assertPage(htmlOut, label) {
  if (!htmlOut.startsWith("<!doctype html>")) throw new Error(`${label}: missing doctype`);
  if (!htmlOut.endsWith("</html>")) throw new Error(`${label}: missing closing html`);
  for (const needle of [
    'meta name="generator" content="Waloogle Builder"',
    'meta name="walrus:built-with" content="waloogle-builder"',
    'meta name="walrus:template"',
    'application/ld+json',
    'built with <a href="https://waloogle.wal.app/build.html">Waloogle Builder</a>',
  ]) {
    if (!htmlOut.includes(needle)) throw new Error(`${label}: missing ${needle}`);
  }
  if (htmlOut.includes("<script>alert")) throw new Error(`${label}: hostile script was not escaped`);
  if (new TextEncoder().encode(htmlOut).length > 1_400_000) throw new Error(`${label}: page exceeds max bytes`);
}

const fxVariants = [
  [],
  ...FX.map(f => [f.id]),
  FX.map(f => f.id),
];
let checked = 0;

for (const template of Object.keys(TEMPLATES)) {
  for (const bg of BGS.map(b => b.id)) {
    for (const layout of LAYOUTS.map(l => l.id)) {
      for (const fx of fxVariants) {
        const combo = `${template}/${bg}/${layout}/${fx.join("+") || "none"}`;
        const style = styleWithDefaults(template, {
          bg,
          layout,
          fx,
          radius: RADII[checked % RADII.length].id,
          button: BUTTONS[checked % BUTTONS.length].id,
          heading: HEADINGS[checked % HEADINGS.length].id,
          align: ALIGNS[checked % ALIGNS.length].id,
          hover: HOVERS[checked % HOVERS.length].id,
          divider: DIVIDERS[checked % DIVIDERS.length].id,
          bgColor:"#102033",
          bgColor2:"#ff8de1",
          bgOverlay:"45",
          bgImage: tinyImage,
        });
        const fields = { ...templateFields(template), style };
        const one = generatePage(fields);
        const two = generatePage(fields);
        if (one !== two) throw new Error(`${combo}: generator is not deterministic`);
        assertPage(one, combo);
        checked++;
      }
    }
  }
}

console.log(`Generator harness passed ${checked} combinations across ${Object.keys(TEMPLATES).length} templates.`);

// ── llms.txt companion (agent-ready spec) ────────────────────────────────────
let llmsChecked = 0;
for (const template of Object.keys(TEMPLATES)) {
  const fields = templateFields(template);
  const a = generateLlms(fields);
  const b = generateLlms(fields);
  if (a !== b) throw new Error(`${template}: generateLlms not deterministic`);
  if (!a.startsWith("# ")) throw new Error(`${template}: llms.txt missing H1`);
  if (!a.includes("## About this page")) throw new Error(`${template}: llms.txt missing About section`);
  if (!a.includes("waloogle.wal.app")) throw new Error(`${template}: llms.txt missing Waloogle reference`);
  if (a.indexOf(String.fromCharCode(0)) !== -1) throw new Error(`${template}: llms.txt has null byte`);
  if (new TextEncoder().encode(a).length > 380_000) throw new Error(`${template}: llms.txt exceeds companion cap`);
  llmsChecked++;
}
// empty/sparse input must still produce a valid spec (custom BYO-HTML mode)
const sparse = generateLlms({ template:"custom", name:"", tag:"", bio:"", suiname:"mysite", links:[], socials:[] });
if (!sparse.startsWith("# mysite")) throw new Error("sparse llms.txt should fall back to suiname");
if (!sparse.includes("## About this page")) throw new Error("sparse llms.txt missing About section");
// fully empty must still yield a titled, valid spec
const empty = generateLlms({ template:"custom" });
if (!empty.startsWith("# Untitled")) throw new Error("empty llms.txt should fall back to Untitled");
console.log(`llms.txt harness passed ${llmsChecked} templates + sparse fallback.`);

// ── Add-on blocks + Waloogle badge (2026-07-03) ──────────────────────────────
const hostileBlocks = {
  stats:   { on:true, items:`Holders: ${hostile}\nplain value line\n: empty label` },
  quote:   { on:true, text:hostile, who:hostile },
  video:   { on:true, url:"https://www.youtube.com/watch?v=dQw4w9WgXcQ", caption:hostile },
  roadmap: { on:true, items:`[x] ${hostile}\n[ ] planned thing\nno checkbox line` },
  faq:     { on:true, items:`${hostile} — ${hostile}\nQ two - answer two\nline without separator` },
  cta:     { on:true, label:hostile, url:hostile },
};
let blocksChecked = 0;
for (const template of Object.keys(TEMPLATES)) {
  const fields = { ...templateFields(template), blocks: hostileBlocks, style: styleWithDefaults(template, {}) };
  const a = generatePage(fields);
  const b = generatePage(fields);
  if (a !== b) throw new Error(`${template}+blocks: not deterministic`);
  assertPage(a, `${template}+blocks`);
  for (const needle of ['class="blocks"', 'blk-stats', 'blk-quote', 'youtube-nocookie.com/embed/dQw4w9WgXcQ', 'blk-roadmap', 'blk-faq']) {
    if (!a.includes(needle)) throw new Error(`${template}+blocks: missing ${needle}`);
  }
  // badge default = show
  if (!a.includes('class="wg-badge"')) throw new Error(`${template}: default badge missing`);
  // badge hide
  const hidden = generatePage({ ...fields, style: styleWithDefaults(template, { badge:"hide" }) });
  if (hidden.includes('class="wg-badge"')) throw new Error(`${template}: badge=hide still renders badge`);
  // blocks off / absent must not render
  const none = generatePage({ ...templateFields(template), style: styleWithDefaults(template, {}) });
  if (none.includes('class="blocks"')) throw new Error(`${template}: blocks rendered with no block state`);
  // non-YouTube video falls back to a link, never an iframe
  const linkFall = generatePage({ ...fields, blocks:{ video:{ on:true, url:"https://example.com/watch?v=abc", caption:"" } } });
  if (linkFall.includes("<iframe")) throw new Error(`${template}: non-YouTube URL produced an iframe`);
  blocksChecked++;
}
// llms.txt mirrors blocks
const llmsBlocks = generateLlms({ ...templateFields("profile"), blocks: hostileBlocks });
for (const needle of ["## Call to action", "## Roadmap", "## FAQ"]) {
  if (!llmsBlocks.includes(needle)) throw new Error(`llms.txt missing ${needle} for enabled blocks`);
}
const llmsNoBlocks = generateLlms(templateFields("profile"));
if (llmsNoBlocks.includes("## Roadmap")) throw new Error("llms.txt shows Roadmap with blocks off");
console.log(`Blocks + badge harness passed ${blocksChecked} templates.`);
