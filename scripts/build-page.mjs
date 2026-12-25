// Puts the owner's page (relay/page/) together into relay/src/page.ts: one text, with its style, script and icons, and the font.
//   node scripts/build-page.mjs
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), ".."), read = (f) => readFileSync(join(ROOT, "relay/page", f), "utf8")
const { icons } = JSON.parse(read("icons.json"))
const svg = (n) => { if (!icons[n]) throw new Error(`no icon ${n} in icons.json`); return `<svg class="i" data-icon="${n}" viewBox="0 0 24 24" aria-hidden="true">${icons[n]}</svg>` }
// a tunnel's arch, in blocks
const mark = `<svg viewBox="0 0 28 18.3" aria-hidden="true">${[[0, 0], [1, 0], [2, 0], [0, 1], [2, 1]].map(([x, y]) => `<rect x="${x * 9.7}" y="${y * 9.7}" width="8.6" height="8.6" rx="2"/>`).join("")}</svg>`
const page = read("page.html").replace("{{mark}}", mark).replace(/\{\{icons:([\w,-]+)\}\}/g, (_, l) => l.split(",").map(svg).join("")).replace(/\{\{icon:([\w-]+)\}\}/g, (_, n) => svg(n)).replace(/\{\{([\w-]+\.(?:css|js))\}\}/g, (_, f) => read(f).trim())
// Inter (OFL, site/public/fonts/LICENSE.txt), as on the website
writeFileSync(join(ROOT, "relay/src/page.ts"), `// Made by scripts/build-page.mjs from relay/page/: change it there.\nexport const PAGE = ${JSON.stringify(page)}\nexport const INTER = "${readFileSync(join(ROOT, "site/public/fonts/Inter.woff2")).toString("base64")}"\n`)
console.log(`relay/src/page.ts is built, ${Math.round(page.length / 1024)} KB and the font`)
