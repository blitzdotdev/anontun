// Puts the owner's page (relay/page/) together into relay/src/page.ts, one text: page.html with its style, script, icons
// and Blueprint (https://blueprintjs.com, Apache 2.0), as it comes, cut down to what the page uses.
//   node scripts/build-page.mjs
//   node scripts/build-page.mjs <folder>     Blueprint too: from a folder with npm i @blueprintjs/core @blueprintjs/icons purgecss
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), ".."), at = (f) => join(ROOT, "relay/page", f), read = (f) => readFileSync(at(f), "utf8")
const page = read("page.html"), from = process.argv[2], lib = (f) => join(resolve(from), "node_modules/@blueprintjs", f), need = from && createRequire(join(resolve(from), "x.js"))
const version = (p) => JSON.parse(readFileSync(lib(`${p}/package.json`), "utf8")).version
if (from) {
  const names = [...new Set([...page.matchAll(/\{\{icons?:([\w,-]+)\}\}/g)].flatMap((m) => m[1].split(",")))]
  writeFileSync(at("icons.json"), JSON.stringify({ from: `@blueprintjs/icons ${version("icons")}, Apache License 2.0`, icons: Object.fromEntries(names.map((n) => [n, need(lib(`icons/lib/cjs/generated/16px/paths/${n}.js`)).default])) }, null, 1) + "\n")
}
const { icons } = JSON.parse(read("icons.json"))
const svg = (n) => { if (!icons[n]) throw new Error(`no icon ${n}: run this with Blueprint's folder`); return `<svg class="bp6-icon" data-icon="${n}" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">${icons[n].map((d) => `<path d="${d}" fill="currentColor" fill-rule="evenodd"/>`).join("")}</svg>` }
const drawn = page.replace(/\{\{icons:([\w,-]+)\}\}/g, (_, l) => l.split(",").map(svg).join("")).replace(/\{\{icon:([\w-]+)\}\}/g, (_, n) => svg(n))
if (from) {
  const { PurgeCSS } = need("purgecss"), [{ css }] = await new PurgeCSS().purge({ content: [{ raw: drawn + read("page.js"), extension: "html" }], css: [{ raw: readFileSync(lib("core/lib/css/blueprint.css"), "utf8") }], variables: true, fontFace: true, keyframes: true, safelist: ["bp6-dark"] })
  writeFileSync(at("blueprint.css"), `/* Blueprint ${version("core")}, https://blueprintjs.com, Copyright Palantir Technologies, Apache License 2.0. Only what the page uses: scripts/build-page.mjs */\n${css.replace(/@charset "UTF-8";/, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s*\n\s*/g, " ").replace(/\s*([{};,])\s*/g, "$1").replace(/;}/g, "}").trim()}\n`)
}
if (!existsSync(at("blueprint.css"))) throw new Error("no blueprint.css: run this with Blueprint's folder")
const whole = drawn.replace(/\{\{([\w-]+\.(?:css|js))\}\}/g, (_, f) => read(f).trim())
writeFileSync(join(ROOT, "relay/src/page.ts"), `// Made by scripts/build-page.mjs from relay/page/: change it there.\nexport const PAGE = ${JSON.stringify(whole)}\n`)
console.log(`relay/src/page.ts is built, ${Math.round(whole.length / 1024)} KB`)
