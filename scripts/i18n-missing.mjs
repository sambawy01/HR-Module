// Lists translation keys used in src/ (t("x.y")) that are not in the dictionaries.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
const dicts = ["src/lib/i18n/common.ts", "src/lib/i18n/modules.ts"].map((f) => { try { return readFileSync(f, "utf8"); } catch { return ""; } }).join("\n");
const have = new Set([...dicts.matchAll(/^\s*"([a-z0-9_.]+)":/gm)].map((m) => m[1]));
const used = new Set();
const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f)) for (const m of readFileSync(p, "utf8").matchAll(/\bt\("([a-z0-9_.]+)"/g)) used.add(m[1]); } };
walk("src");
const missing = [...used].filter((k) => !have.has(k)).sort();
console.log(missing.join("\n"));
console.error(`${missing.length} missing, ${used.size} used`);
