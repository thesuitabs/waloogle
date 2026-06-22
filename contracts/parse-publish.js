import { readFileSync } from "fs";
// Strip any leading non-JSON lines (build notes)
let raw = readFileSync("/tmp/waloogle-publish.json", "utf8");
const jsonStart = raw.indexOf("{");
raw = raw.slice(jsonStart);
const d = JSON.parse(raw);
if (d.error) { console.log("ERROR:", JSON.stringify(d.error).slice(0, 300)); process.exit(1); }
for (const ch of (d.objectChanges || [])) {
  const ot = ch.objectType || "";
  if (ch.type === "published") console.log("PACKAGE_ID:        ", ch.packageId);
  if (ot.includes("WaloogleIndex")) console.log("WALOOGLE_INDEX_ID: ", ch.objectId);
  if (ot.includes("AdminCap")) console.log("ADMIN_CAP_ID:      ", ch.objectId);
}
