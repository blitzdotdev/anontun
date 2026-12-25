// Builds site/public/: index.html from page.html and the figure, deploy/ (Deploy with Cloudflare) from deploy/, and relay/, the relay as
// that page puts it on an account (npm run build makes it first; wrangler deploy runs both).
//   node site/build.mjs
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { unstable_readConfig } from "wrangler"
import { fill } from "../scripts/parts.mjs"
import { tunnelSvg, FIGURE_CSS } from "./figure.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const html = readFileSync(join(HERE, "page.html"), "utf8")
  .replace("<!--FIGURE_CSS-->", FIGURE_CSS)
  .replace("<!--FIGURE-->", tunnelSvg())
writeFileSync(join(HERE, "public", "index.html"), html)
console.log(`wrote site/public/index.html ${Math.round(html.length / 1024)} KB`)

const out = join(HERE, "public"), at = (...p) => join(HERE, "..", ...p), text = (f) => readFileSync(f, "utf8"); for (const d of ["deploy", "relay"]) mkdirSync(join(out, d), { recursive: true })
writeFileSync(join(out, "deploy/index.html"), fill(text(join(HERE, "deploy/page.html")))); copyFileSync(join(HERE, "deploy/deploy.js"), join(out, "deploy/deploy.js"))
writeFileSync(join(out, "deploy/style.css"), text(at("relay/page/style.css")).replace("/admin/inter.woff2", "/fonts/Inter.woff2") + text(join(HERE, "deploy/style.css")))
const c = unstable_readConfig({ config: at("relay/wrangler.toml") })
writeFileSync(join(out, "relay/relay.json"), JSON.stringify({ compatibility_date: c.compatibility_date, compatibility_flags: c.compatibility_flags, durable_objects: c.durable_objects.bindings, migrations: c.migrations }))
copyFileSync(at("cli/relay/worker.js"), join(out, "relay/worker.js")); copyFileSync(at("cli/relay/admin.worker.js"), join(out, "relay/admin.js"))
console.log("wrote site/public/deploy/ and site/public/relay/")
