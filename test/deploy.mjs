#!/usr/bin/env node
// `anontun deploy`, with the real wrangler, against a stand-in for Cloudflare's API: what a person runs, what gets uploaded, and
// that the uploaded Worker is a relay that works.
//   node test/deploy.mjs        (npm run build first; WRANGLER=<its bin/wrangler.js> for another version of it)
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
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
    const vars = metadata.keep_bindings?.includes("plain_text") ? { ...w?.vars } : {}; for (const b of metadata.bindings) if (b.type === "plain_text") vars[b.name] = b.text
    workers.set(key(name), { ...w, vars, secrets, tag: metadata.migrations?.new_tag ?? w?.tag, metadata, code: await form.get(metadata.main_module).text(), times: (w?.times ?? 0) + 1 })
    if (act) return ok({ id: "v2", startup_time_ms: 1, resources: { script: { etag: "e" }, bindings: [] }, metadata: { has_preview: false } })
    return ok({ id: name, tag: "x", deployment_id: "d", startup_time_ms: 1, default_environment: {}, entry_point: "worker.js" })
  }
  if (!w) return missing()
  if (act === "secrets") return ok(Object.keys(w.secrets).map((name) => ({ name, type: "secret_text" })))
  if (act === "domains" && m[2].endsWith("/changeset")) return ok({ added: JSON.parse(body).map((d) => ({ hostname: d.hostname })), removed: [], updated: [], conflicting: [] })
  if (act === "domains") { w.domains = JSON.parse(body).origins.map((d) => d.hostname); return ok(w.domains.map((hostname) => ({ hostname }))) }
  if (act === "routes") { w.routes = JSON.parse(body).map((x) => x.pattern); return ok(w.routes) }
  if (act === "subdomain") return ok({ enabled: true, previews_enabled: false })
  if (act === "versions" || act === "deployments") return ok({ items: [], deployments: [] })
  return ok({})
})
await new Promise((r) => api.listen(0, "127.0.0.1", r))
const env = { PATH: process.env.PATH, HOME: home, CLOUDFLARE_API_BASE_URL: `http://127.0.0.1:${api.address().port}/client/v4`, CLOUDFLARE_API_TOKEN: "test", WRANGLER_SEND_METRICS: "false", ANONTUN_WRANGLER: WRANGLER, NO_PROXY: "*" }
// DNS, and what answers at the addresses, as this says (nothing goes to the real ones: they may be someone's)
const stub = join(home, "stub.mjs"), dnsFile = join(home, "dns.json"), as = (x) => writeFileSync(dnsFile, JSON.stringify(x))
writeFileSync(stub, `import dns from "node:dns/promises"; import { readFileSync, writeFileSync } from "node:fs"; const { fetch } = globalThis, is = () => JSON.parse(readFileSync(${JSON.stringify(dnsFile)}))
if (process.argv[1].endsWith("cli.mjs")) { dns.resolve4 = async (h) => { if (is().names?.some((n) => n.startsWith("*") ? h.endsWith(n.slice(1)) : n === h)) return ["192.0.2.1"]; throw Object.assign(new Error("no " + h), { code: "ENOTFOUND" }) }; dns.resolveSoa = async (h) => { if (h === "example.com") return {}; throw new Error("no") }
globalThis.fetch = async (u, o) => { const a = is().answers; u = String(u)
  if (u === "https://anontun.someone.workers.dev/admin/api/links" && !is().down) { const x = is(), name = JSON.parse(o.body).name; writeFileSync(${JSON.stringify(dnsFile)}, JSON.stringify({ ...x, asked: { auth: o.headers.authorization, name } })); return Response.json({ secret: "5".repeat(48) }) }
  if (u.includes("tunnel.example.com") && a) return new Response(a, { status: a === "a shop" ? 200 : 404 })
  throw new Error("nothing answers at " + u) } }`)
as({ down: true })
const run = (args, more = {}) => new Promise((done) => { const p = spawn(process.execPath, [join(ROOT, "cli/src/cli.mjs"), ...args], { cwd: home, env: { ...env, NODE_OPTIONS: `--import ${stub}`, ANONTUN_WAIT: "0", ...more }, stdio: ["ignore", "pipe", "pipe"] }); let out = ""; for (const s of [p.stdout, p.stderr]) s.on("data", (d) => { out += d; if (process.env.VERBOSE) process.stderr.write(d) }); p.on("close", (code) => done({ code, out })) })
const file = join(home, ".config/anontun/relays.json"), kept = () => JSON.parse(readFileSync(file, "utf8")), known = () => kept().relays.anontun, pass = (what) => console.log(`PASS  deploy: ${what}`), wait = (ms) => new Promise((r) => setTimeout(r, ms))
let dev
try {
  // the first time: a Worker with an owner's password from the start, kept here and not printed where a machine reads
  let r = await run(["deploy"]); assert.equal(r.code, 0, r.out)
  const w = workers.get("acc1/anontun"), owner = w.secrets.OWNER_PASSWORD, address = "https://anontun.someone.workers.dev"
  assert.match(owner, /^[0-9a-f]{48}$/); assert.deepEqual(kept(), { last: "anontun", relays: { anontun: { address, account: "acc1", owner, page: "https://anontun-admin.someone.workers.dev" } } }); assert.equal(statSync(file).mode & 0o777, 0o600); assert.ok(!r.out.includes(owner)); assert.match(r.out, /isn't reachable yet/)
  assert.deepEqual(w.metadata.migrations, { new_tag: "v2", steps: [{ new_sqlite_classes: ["TunnelDO"] }, { new_sqlite_classes: ["LinksDO"] }] }); assert.notEqual(w.metadata.observability?.enabled, true); pass("one command, a password for its owner from the start")
  const door = workers.get("acc1/anontun-admin"); assert.deepEqual(door.metadata.bindings, [{ name: "RELAY", type: "service", service: "anontun", entrypoint: "AdminPage" }]); assert.deepEqual(door.secrets, {}); assert.match(door.code, /env\.RELAY\.fetch/); assert.match(r.out, /Admin page: https:\/\/anontun-admin\.someone\.workers\.dev /); pass("without a domain, the admin page at an address of its own")

  // again: the new version, the same password; nothing is migrated twice; and it answers now, so this computer gets its link
  as({}); r = await run(["deploy"]); assert.equal(r.code, 0, r.out); let now = workers.get("acc1/anontun"); assert.equal(now.times, 2); assert.equal(now.secrets.OWNER_PASSWORD, owner); assert.equal(now.metadata.migrations, undefined); assert.match(r.out, /up to date[\s\S]*npx anontun 3000/); assert.equal(known().link, `${address}/${"5".repeat(48)}`)
  assert.equal(JSON.parse(readFileSync(dnsFile)).asked.auth, `Bearer ${owner}`); assert.ok(now.metadata.keep_bindings?.includes("secret_text"), "Cloudflare is told to keep the password"); pass("again: up to date, the password stays, this computer has a link")
  r = await run(["deploy", "--new-password"]); assert.equal(r.code, 0, r.out); now = workers.get("acc1/anontun"); assert.ok(now.metadata.keep_bindings.includes("plain_text"), "and what was set in the dashboard"); assert.notEqual(now.secrets.OWNER_PASSWORD, owner); assert.equal(known().owner, now.secrets.OWNER_PASSWORD); pass("--new-password")
  // a relay of before there were links, with one secret (tag v1): it gets an owner, and the list
  workers.set("acc1/old-admin", { secrets: {}, times: 1 }); workers.set("acc1/old", { secrets: { RELAY_SECRET: "x" }, tag: "v1", times: 1 }); r = await run(["deploy", "--name", "old"]); assert.equal(r.code, 0, r.out); const old = workers.get("acc1/old"); assert.match(old.secrets.OWNER_PASSWORD, /^[0-9a-f]{48}$/); assert.deepEqual(old.metadata.migrations, { old_tag: "v1", new_tag: "v2", steps: [{ new_sqlite_classes: ["LinksDO"] }] }); assert.equal(workers.get("acc1/old-admin").times, 1); assert.match(r.out, /another Worker called old-admin/); assert.equal(kept().relays.old.page, null); assert.match((await run(["admin", "--name", "old"])).out, /no admin page yet/); pass("a relay from before gets an owner; another Worker isn't written over for its page")
  // a Worker of that name that is something else is not written over
  workers.set("acc1/shop", { secrets: {}, times: 1 }); r = await run(["deploy", "--name", "shop"]); assert.equal(r.code, 1); assert.match(r.out, /already/); assert.equal(workers.get("acc1/shop").times, 1); r = await run(["deploy", "--name", "Bad Name"]); assert.match(r.out, /a name is/); pass("another Worker is not written over")
  // several accounts: said, not guessed
  accounts = [...accounts, { id: "acc2", name: "Work" }]; r = await run(["deploy", "--name", "second"]); assert.equal(r.code, 1); assert.match(r.out, /CLOUDFLARE_ACCOUNT_ID[\s\S]*Mine[\s\S]*Work/); r = await run(["deploy", "--name", "second"], { CLOUDFLARE_ACCOUNT_ID: "acc2" }); assert.equal(r.code, 0, r.out); assert.ok(workers.has("acc2/second")); assert.equal(kept().last, "second")
  const before = known(); r = await run(["deploy"], { CLOUDFLARE_ACCOUNT_ID: "acc2" }); assert.equal(r.code, 1); assert.match(r.out, /on another Cloudflare account/); assert.ok(!workers.has("acc2/anontun")); assert.deepEqual(known(), before); pass("several accounts; a relay on one keeps its password")

  // on a domain: names for tunnels are given out once they work, not before
  accounts = accounts.slice(0, 1); const first = known().link, onDomain = (...a) => run(["deploy", "--domain", "tunnel.example.com", ...a])
  const w2 = () => workers.get("acc1/anontun"), relay = '{"error":{"code":"not_found","message":"no route"}}'
  as({}); r = await onDomain(); assert.equal(r.code, 0, r.out); assert.deepEqual([w2().domains, w2().routes, w2().vars], [["tunnel.example.com"], ["*.tunnel.example.com/*"], { TUNNEL_HOST: "" }]); assert.match(r.out, /add the DNS record {2}A {2}\*\.tunnel\.example\.com/)
  assert.deepEqual([known().link, known().domain, known().page], [`https://tunnel.example.com/${first.split("/").pop()}`, "tunnel.example.com", "https://anontun-admin.someone.workers.dev"])
  // at a terminal, the record is added there and then, by cf (a stand-in, which says what it was asked)
  if (spawnSync("script", ["--version"]).status === 0) {
    const asked = join(home, "cf.log"), cf = join(home, "cf.mjs"); writeFileSync(cf, `import { appendFileSync, writeFileSync } from "node:fs"; appendFileSync(${JSON.stringify(asked)}, JSON.stringify(process.argv.slice(2)) + "\\n"); if (process.argv[2] === "dns") writeFileSync(${JSON.stringify(dnsFile)}, JSON.stringify({ names: ["*.tunnel.example.com"], answers: ${JSON.stringify(relay)} }))`)
    const p = spawn("script", ["-qec", `${process.execPath} ${join(ROOT, "cli/src/cli.mjs")} deploy --domain tunnel.example.com`, "/dev/null"], { cwd: home, env: { ...env, NODE_OPTIONS: `--import ${stub}`, ANONTUN_WAIT: "20", ANONTUN_CF: cf }, stdio: ["pipe", "pipe", "ignore"] }); let out = "", said = false
    p.stdout.on("data", (d) => { out += d; if (!said && out.includes("[Y/n]")) { said = true; p.stdin.write("y\n") } }); await new Promise((r) => p.on("close", r))
    const [login, record] = readFileSync(asked, "utf8").trim().split("\n").map((l) => JSON.parse(l)); assert.deepEqual(login, ["auth", "login"]); assert.deepEqual(record.slice(0, 5), ["dns", "records", "create", "--zone", "example.com"]); assert.deepEqual(JSON.parse(record[6]), { type: "A", name: "*.tunnel.example.com", content: "192.0.2.1", proxied: true, ttl: 1 })
    assert.deepEqual(w2().vars, { TUNNEL_HOST: "tunnel.example.com" }); assert.match(out, /Admin page: https:\/\/tunnel\.example\.com /); assert.ok(!out.includes(known().owner)); w2().vars = {}; pass("at a terminal: the DNS record too")
  }
  as({ names: ["*.tunnel.example.com"] }); r = await onDomain(); assert.match(r.out, /doesn't answer yet/); assert.ok(!w2().vars.TUNNEL_HOST)
  as({ names: ["*.tunnel.example.com"], answers: relay }); r = await onDomain(); assert.equal(r.code, 0, r.out); assert.deepEqual(w2().vars, { TUNNEL_HOST: "tunnel.example.com" }); assert.match(r.out, /Tunnels are https:\/\/<token>\.tunnel\.example\.com/); assert.equal(w2().secrets.OWNER_PASSWORD, known().owner); assert.equal(known().page, "https://tunnel.example.com"); r = await run(["admin"]); assert.match(r.out, /^https:\/\/tunnel\.example\.com\n/); assert.ok(!r.out.includes(known().owner))
  pass("on a domain: its address, a route and names for tunnels, once they work")
  r = await run(["deploy", "--new-password"]); assert.equal(r.code, 0, r.out); assert.deepEqual(w2().vars, { TUNNEL_HOST: "tunnel.example.com" }); assert.deepEqual([known().domain, known().owner], ["tunnel.example.com", w2().secrets.OWNER_PASSWORD]); pass("the domain stays at the next deploy")
  // a site that is there already is not taken over by a script
  as({ names: ["tunnel.example.com"], answers: "a shop" }); const { times } = w2(); r = await onDomain(); assert.equal(r.code, 1); assert.match(r.out, /is in use/); assert.equal(w2().times, times); r = await run(["deploy", "--domain", "nonsense"]); assert.match(r.out, /a domain is like/); 
  if (spawnSync("script", ["--version"]).status === 0) { // a person is asked, and no is no
    const p = spawn("script", ["-qec", `${process.execPath} ${join(ROOT, "cli/src/cli.mjs")} deploy --domain tunnel.example.com`, "/dev/null"], { cwd: home, env: { ...env, NODE_OPTIONS: `--import ${stub}`, ANONTUN_WAIT: "0" }, stdio: ["pipe", "pipe", "ignore"] }); let out = "", said = false
    p.stdout.on("data", (d) => { out += d; if (!said && out.includes("[y/N]")) { said = true; p.stdin.write("\n") } }); await new Promise((r) => p.on("close", r)); assert.ok(said, out); assert.match(out, /is in use by something else/); assert.equal(w2().times, times)
  }
  pass("a site in use is not taken over")
  // another domain than before: names under the old one are not given out any more
  as({}); r = await run(["deploy", "--domain", "other.example.com"]); assert.equal(r.code, 0, r.out); assert.deepEqual([w2().domains, w2().vars.TUNNEL_HOST], [["other.example.com"], ""]); pass("another domain")
  // the Worker was deleted: the new one doesn't know the old link
  as({ down: true }); workers.delete("acc1/anontun"); r = await run(["deploy"]); assert.equal(r.code, 0, r.out); assert.equal(known().link, undefined); assert.equal(known().owner, w2().secrets.OWNER_PASSWORD)
  // stopped half way: the password isn't left in a file
  { const tmp = join(home, "tmp"); mkdirSync(tmp); const p = spawn(process.execPath, [join(ROOT, "cli/src/cli.mjs"), "deploy", "--new-password"], { cwd: home, env: { ...env, TMPDIR: tmp, NODE_OPTIONS: `--import ${stub}`, ANONTUN_WAIT: "0" }, stdio: "ignore" }); for (let i = 0; i < 400 && !readdirSync(tmp).some((d) => existsSync(join(tmp, d, ".owner"))); i++) await wait(25); assert.ok(readdirSync(tmp).some((d) => existsSync(join(tmp, d, ".owner")))); p.kill("SIGINT"); await new Promise((r) => p.on("close", r)); assert.ok(!readdirSync(tmp).some((d) => existsSync(join(tmp, d, ".owner")))) }
  pass("deleted and deployed again; stopped half way")
  now = w2()

  // what was uploaded is a relay, and the link opens it: run it, as Cloudflare would
  const dir = join(home, "up"), port = 20000 + Math.floor(Math.random() * 20000), site = http.createServer((q, s) => s.end("hello")); mkdirSync(dir); writeFileSync(join(dir, "worker.js"), now.code)
  writeFileSync(join(dir, "wrangler.toml"), readFileSync(join(ROOT, "cli/relay/wrangler.toml"), "utf8").replace(/^main = .*/m, 'main = "worker.js"')); await new Promise((r) => site.listen(0, "127.0.0.1", r))
  dev = spawn(process.execPath, [WRANGLER, "dev", "--port", String(port), "--inspector-port", String(port + 1), "--local", "--var", `OWNER_PASSWORD:${now.secrets.OWNER_PASSWORD}`], { cwd: dir, env: { PATH: process.env.PATH, HOME: home, WRANGLER_SEND_METRICS: "false" }, stdio: "ignore", detached: true })
  const local = `http://127.0.0.1:${port}`; for (let i = 0; i < 100 && !(await fetch(local).then((r) => r.status === 404, () => false)); i++) await wait(300)
  writeFileSync(file, JSON.stringify({ last: "local", relays: { local: { address: local, owner: now.secrets.OWNER_PASSWORD } } })) // as kept after a deploy
  const cli = spawn(process.execPath, [join(ROOT, "cli/src/cli.mjs"), String(site.address().port)], { env: { PATH: process.env.PATH, HOME: home }, stdio: ["ignore", "pipe", "inherit"] }); let out = ""; cli.stdout.on("data", (d) => { out += d })
  let url; for (let i = 0; i < 60 && !url; i++) { await wait(200); url = /http:\/\/\S+\/t\/\S+/.exec(out)?.[0] } assert.ok(url, out); assert.equal(await (await fetch(url)).text(), "hello"); assert.equal((await fetch(`${local}/_health`)).status, 404); cli.kill(); site.close(); pass("what was uploaded opens a tunnel, with nothing set")
} catch (e) { console.error(`${e.stack}\nasked: ${asked.slice(-25).join("\n       ")}`); process.exitCode = 1 } finally {
  if (dev) try { process.kill(-dev.pid, "SIGKILL") } catch {}
  api.close(); api.closeAllConnections(); rmSync(home, { recursive: true, force: true })
}
