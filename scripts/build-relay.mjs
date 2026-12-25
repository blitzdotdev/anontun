// Builds the relay into cli/relay/worker.js, which the npm package carries: `anontun deploy` puts it on a Cloudflare
// account as it is, so nobody has to clone or build anything.
//   node scripts/build-relay.mjs
import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), ".."), to = join(ROOT, "cli/relay"), tmp = mkdtempSync(join(tmpdir(), "anontun-build-"))
execFileSync("npx", ["wrangler", "deploy", "--dry-run", "--outdir", tmp], { cwd: join(ROOT, "relay"), stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, WRANGLER_SEND_METRICS: "false" } })
mkdirSync(to, { recursive: true })
writeFileSync(join(to, "worker.js"), readFileSync(join(tmp, "worker.js"), "utf8").replace(/\n\/\/# sourceMappingURL=.*\s*$/, "\n"))
copyFileSync(join(ROOT, "relay/wrangler.toml"), join(to, "wrangler.toml"))
for (const f of ["worker.js", "wrangler.toml"]) copyFileSync(join(ROOT, "relay/admin", f), join(to, `admin.${f}`))
rmSync(tmp, { recursive: true, force: true })
console.log("cli/relay/worker.js is built")
