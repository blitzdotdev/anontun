#!/usr/bin/env node
// `anontun deploy`, with the real wrangler, against a stand-in for Cloudflare's API: what a person runs, what gets uploaded, and
// that the uploaded Worker is a relay whose link works.
//   node test/deploy.mjs        (npm run build first; WRANGLER=<its bin/wrangler.js> for another version of it)
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), ".."), WRANGLER = process.env.WRANGLER ?? join(ROOT, "node_modules/wrangler/bin/wrangler.js"), home = mkdtempSync(join(tmpdir(), "anontun-deploy-"))
let accounts = [{ id: "acc1", name: "Mine" }], loggedIn = true
const workers = new Map(), asked = [] // workers: name → {secrets, tag, metadata, code}
const api = http.createServer(async (q, r) => {
  const chunks = []; for await (const c of q) chunks.push(c)
  const body = Buffer.concat(chunks), path = new URL(q.url, "http://x").pathname.replace(/^\/client\/v4/, ""), ok = (result) => { r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ success: true, errors: [], messages: [], result })) }
  const no = (status, code, message) => { r.statusCode = status; r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ success: false, errors: [{ code, message }], messages: [], result: null })) }
  asked.push(`${q.method} ${path}`)
  if (!loggedIn) return no(401, 10000, "Authentication error")
  if (path === "/user") return ok({ id: "u", email: "someone@example.com" })
  if (path === "/user/tokens/verify") return ok({ id: "t", status: "active" })
  if (path === "/accounts") return ok(accounts)
  if (path === "/memberships") return ok(accounts.map((a) => ({ id: a.id, account: a })))
  const m = /^\/accounts\/([^/]+)\/workers\/(.*)$/.exec(path); if (!m) return no(404, 7003, `no route ${path}`)
  const key = (n) => `${m[1]}/${n}`, [what, name, act] = m[2].split("/"), w = name && workers.get(key(name)), missing = () => no(404, 10007, "This Worker does not exist on your account.")
  if (what === "scripts" && !name) return ok([...workers].filter(([k]) => k.startsWith(`${m[1]}/`)).map(([k, w]) => ({ id: k.split("/")[1], migration_tag: w.tag })))
  if (what === "subdomain") return ok({ subdomain: "someone" })
  if (what === "services") return w ? ok({ id: name, default_environment: { environment: "production", script: { id: name, migration_tag: w.tag, last_deployed_from: "wrangler" } } }) : missing()
  if (what === "workers") return w ? ok({ id: name, name, subdomain: { enabled: true, previews_enabled: false }, observability: { enabled: false }, logpush: false, tags: [], tail_consumers: [] }) : missing()
  if (what !== "scripts") return no(404, 7003, "no route")
  // (a new version of one that is there goes to /versions)
  if ((q.method === "PUT" && !act) || (q.method === "POST" && act === "versions")) {
    const form = await new Response(body, { headers: { "content-type": q.headers["content-type"] } }).formData(), metadata = JSON.parse(await form.get("metadata").text?.() ?? form.get("metadata")), secrets = act && !metadata.keep_bindings?.includes("secret_text") ? {} : { ...w?.secrets }
    for (const b of metadata.bindings) if (b.type === "secret_text") secrets[b.name] = b.text
    workers.set(key(name), { secrets, tag: metadata.migrations?.new_tag ?? w?.tag, metadata, code: await form.get(metadata.main_module).text(), times: (w?.times ?? 0) + 1 })
    if (act) return ok({ id: "v2", startup_time_ms: 1, resources: { script: { etag: "e" }, bindings: [] }, metadata: { has_preview: false } })
    return ok({ id: name, tag: "x", deployment_id: "d", startup_time_ms: 1, default_environment: {}, entry_point: "worker.js" })
  }
  if (!w) return missing()
  if (act === "secrets") return ok(Object.keys(w.secrets).map((name) => ({ name, type: "secret_text" })))
  if (act === "subdomain") return ok({ enabled: true, previews_enabled: false })
  if (act === "versions" || act === "deployments") return ok({ items: [], deployments: [] })
  return ok({})
})
await new Promise((r) => api.listen(0, "127.0.0.1", r))
const env = { PATH: process.env.PATH, HOME: home, CLOUDFLARE_API_BASE_URL: `http://127.0.0.1:${api.address().port}/client/v4`, CLOUDFLARE_API_TOKEN: "test", WRANGLER_SEND_METRICS: "false", ANONTUN_WRANGLER: WRANGLER, NO_PROXY: "*" }
const run = (args, more = {}) => new Promise((done) => { const p = spawn(process.execPath, [join(ROOT, "cli/src/cli.mjs"), ...args], { cwd: home, env: { ...env, ...more }, stdio: ["ignore", "pipe", "pipe"] }); let out = ""; for (const s of [p.stdout, p.stderr]) s.on("data", (d) => { out += d; if (process.env.VERBOSE) process.stderr.write(d) }); p.on("close", (code) => done({ code, out })) })
const file = join(home, ".config/anontun/relay.json"), links = () => JSON.parse(readFileSync(file, "utf8")), pass = (what) => console.log(`PASS  deploy: ${what}`), wait = (ms) => new Promise((r) => setTimeout(r, ms))
let dev
try {
  // the first time: a Worker with a secret from the start, its link kept here and not printed where a machine reads
  let r = await run(["deploy"]); assert.equal(r.code, 0, r.out)
  const w = workers.get("acc1/anontun"), secret = w.secrets.RELAY_SECRET, link = `https://anontun.someone.workers.dev/${secret}`
  assert.match(secret, /^[0-9a-f]{48}$/); assert.deepEqual(links(), { last: "anontun", links: { anontun: link } }); assert.equal(statSync(file).mode & 0o777, 0o600); assert.ok(!r.out.includes(secret)); assert.match(r.out, /npx anontun 3000/)
  assert.deepEqual(w.metadata.migrations, { new_tag: "v1", steps: [{ new_sqlite_classes: ["TunnelDO"] }] }); assert.notEqual(w.metadata.observability?.enabled, true); pass("one command, a secret link from the start")

  // again: the new version, the same link; nothing is migrated twice
  r = await run(["deploy"]); assert.equal(r.code, 0, r.out); let now = workers.get("acc1/anontun"); assert.equal(now.times, 2); assert.equal(now.secrets.RELAY_SECRET, secret); assert.equal(now.metadata.migrations, undefined); assert.match(r.out, /up to date/); assert.equal(links().links.anontun, link)
  assert.ok(now.metadata.keep_bindings?.includes("secret_text"), "Cloudflare is told to keep the secret"); pass("again: up to date, the link stays")
  // one made before, with the old kind of storage (tag v1): it is left as it is
  r = await run(["deploy", "--new-link"]); assert.equal(r.code, 0, r.out); now = workers.get("acc1/anontun"); assert.ok(now.metadata.keep_bindings.includes("plain_text"), "and what was set in the dashboard"); assert.notEqual(now.secrets.RELAY_SECRET, secret); assert.ok(links().links.anontun.endsWith(now.secrets.RELAY_SECRET)); pass("--new-link")
  // a Worker of that name that is something else is not written over
  workers.set("acc1/shop", { secrets: {}, times: 1 }); r = await run(["deploy", "--name", "shop"]); assert.equal(r.code, 1); assert.match(r.out, /already/); assert.equal(workers.get("acc1/shop").times, 1); r = await run(["deploy", "--name", "Bad Name"]); assert.match(r.out, /a name is/); pass("another Worker is not written over")
  // several accounts: said, not guessed
  accounts = [...accounts, { id: "acc2", name: "Work" }]; r = await run(["deploy", "--name", "second"]); assert.equal(r.code, 1); assert.match(r.out, /CLOUDFLARE_ACCOUNT_ID[\s\S]*Mine[\s\S]*Work/); r = await run(["deploy", "--name", "second"], { CLOUDFLARE_ACCOUNT_ID: "acc2" }); assert.equal(r.code, 0, r.out); assert.ok(workers.has("acc2/second")); assert.equal(links().last, "second"); pass("several accounts")

  // what was uploaded is a relay, and the link opens it: run it, as Cloudflare would
  const dir = join(home, "up"), port = 20000 + Math.floor(Math.random() * 20000), site = http.createServer((q, s) => s.end("hello")); mkdirSync(dir); writeFileSync(join(dir, "worker.js"), now.code)
  writeFileSync(join(dir, "wrangler.toml"), readFileSync(join(ROOT, "cli/relay/wrangler.toml"), "utf8").replace(/^main = .*/m, 'main = "worker.js"')); await new Promise((r) => site.listen(0, "127.0.0.1", r))
  dev = spawn(process.execPath, [WRANGLER, "dev", "--port", String(port), "--inspector-port", String(port + 1), "--local", "--var", `RELAY_SECRET:${now.secrets.RELAY_SECRET}`], { cwd: dir, env: { PATH: process.env.PATH, HOME: home, WRANGLER_SEND_METRICS: "false" }, stdio: "ignore", detached: true })
  const local = `http://127.0.0.1:${port}/${now.secrets.RELAY_SECRET}`; for (let i = 0; i < 100 && !(await fetch(`${local}/_health`).then((r) => r.ok, () => false)); i++) await wait(300)
  writeFileSync(file, JSON.stringify({ last: "local", links: { local } })) // as kept: no ANONTUN_RELAY
  const cli = spawn(process.execPath, [join(ROOT, "cli/src/cli.mjs"), String(site.address().port)], { env: { PATH: process.env.PATH, HOME: home }, stdio: ["ignore", "pipe", "inherit"] }); let out = ""; cli.stdout.on("data", (d) => { out += d })
  let url; for (let i = 0; i < 60 && !url; i++) { await wait(200); url = /http:\/\/\S+\/t\/\S+/.exec(out)?.[0] } assert.ok(url, out); assert.equal(await (await fetch(url)).text(), "hello"); assert.equal((await fetch(`http://127.0.0.1:${port}/_health`)).status, 404); cli.kill(); site.close(); pass("what was uploaded opens a tunnel, with the kept link and nothing set")
} catch (e) { console.error(`${e.stack}\nasked: ${asked.slice(-25).join("\n       ")}`); process.exitCode = 1 } finally {
  if (dev) try { process.kill(-dev.pid, "SIGKILL") } catch {}
  api.close(); api.closeAllConnections(); rmSync(home, { recursive: true, force: true })
}
