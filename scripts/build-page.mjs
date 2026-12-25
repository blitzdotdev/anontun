// Puts the owner's page (relay/page/) together into relay/src/page.ts: one text, with its style, script and icons, and the font.
//   node scripts/build-page.mjs
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { fill } from "./parts.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), ".."), read = (f) => readFileSync(join(ROOT, "relay/page", f), "utf8")
const page = fill(read("page.html")).replace(/\{\{([\w-]+\.(?:css|js))\}\}/g, (_, f) => read(f).trim())
// Inter (OFL, site/public/fonts/LICENSE.txt), as on the website
writeFileSync(join(ROOT, "relay/src/page.ts"), `// Made by scripts/build-page.mjs from relay/page/: change it there.\nexport const PAGE = ${JSON.stringify(page)}\nexport const INTER = "${readFileSync(join(ROOT, "site/public/fonts/Inter.woff2")).toString("base64")}"\n`)
console.log(`relay/src/page.ts is built, ${Math.round(page.length / 1024)} KB and the font`)
