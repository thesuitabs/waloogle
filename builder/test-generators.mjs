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
