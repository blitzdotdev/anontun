#!/usr/bin/env node
// Deploy with Cloudflare (site/deploy), in a browser, through the website's Worker, against a stand-in for Cloudflare's sign-in and API.
//   node test/site.mjs          (npm run build first; SHOTS=<folder> for pictures)
import assert from "node:assert/strict"
import { spawn, execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { createRequire } from "node:module"
import net from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

let chromium; try { ({ chromium } = createRequire(import.meta.url)("playwright")) } catch { console.log("SKIP  site: no Playwright"); process.exit() }
const ROOT = join(dirname(fileURLToPath(import.meta.url)), ".."), home = mkdtempSync(join(tmpdir(), "anontun-site-")), wait = (ms) => new Promise((r) => setTimeout(r, ms)), pass = (what) => console.log(`PASS  site: ${what}`)
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)) }) })
const port = await freePort(), site = `http://localhost:${port}`, CLIENT = "client1", A = "a".repeat(32), B = "b".repeat(32), Z = "c".repeat(32)

let c, scope, deny, given, revoked // what is on "Cloudflare", and what it was asked
const fresh = () => { c = { accounts: [{ id: A, name: "Mine" }], zones: [{ id: Z, name: "example.com" }], subdomain: "someone", scripts: {}, domains: [], routes: [], dns: [] }; scope = deny = null; revoked = []; given = {} }
const cloudflare = http.createServer(async (q, r) => {
  const chunks = []; for await (const d of q) chunks.push(d)
  const body = Buffer.concat(chunks), url = new URL(q.url, "http://x"), p = url.searchParams, send = (status, x) => { r.writeHead(status, { "content-type": "application/json" }); r.end(JSON.stringify(x)) }, ok = (result) => send(200, { success: true, errors: [], result, result_info: { page: 1, total_pages: 1 } }), no = (status, code, message) => send(status, { success: false, errors: [{ code, message }], result: null })
  if (url.pathname === "/oauth2/auth") { scope = p.get("scope"); given = { challenge: p.get("code_challenge"), to: p.get("redirect_uri") }; assert.equal(p.get("client_id"), CLIENT); r.writeHead(302, { location: `${p.get("redirect_uri")}?${new URLSearchParams({ state: p.get("state"), ...(deny ? { error: "access_denied" } : { code: "code1" }) })}` }); return r.end() }
  if (url.pathname === "/oauth2/token") { const f = new URLSearchParams(body.toString()); return f.get("code") === "code1" && f.get("redirect_uri") === given.to && createHash("sha256").update(f.get("code_verifier")).digest("base64url") === given.challenge ? send(200, { access_token: "tok", token_type: "bearer" }) : send(400, { error: "invalid_grant" }) }
  if (url.pathname === "/oauth2/revoke") { revoked.push(new URLSearchParams(body.toString()).get("token")); return send(200, {}) }
  if (q.headers.authorization !== "Bearer tok") return no(401, 10000, "Authentication error")
  const path = url.pathname.replace("/client/v4", ""), json = () => JSON.parse(body), missing = () => no(404, 10007, "This Worker does not exist on your account.")
  if (path === "/accounts") return ok(c.accounts)
  if (path === "/zones") return ok(p.get("account.id") === A ? c.zones : [])
  let m = /^\/zones\/\w+\/(workers\/routes|dns_records)$/.exec(path)
  if (m) { const list = m[1] === "dns_records" ? c.dns : c.routes; if (q.method === "POST") { list.push(json()); return ok(json()) } return ok(p.get("name.exact") ? list.filter((x) => x.name === p.get("name.exact")) : list) }
  m = /^\/accounts\/(\w+)\/workers\/(.*)$/.exec(path); assert.equal(m[1], A); const [what, name, act, more] = m[2].split("/"), w = c.scripts[name]
  if (what === "subdomain") { if (q.method === "PUT") { if (json().subdomain === "taken") return no(409, 10031, "unavailable"); c.subdomain = json().subdomain } return c.subdomain ? ok({ subdomain: c.subdomain }) : no(404, 10007, "no subdomain") }
  if (what === "domains") return ok(c.domains.filter((d) => d.hostname === p.get("hostname")))
  if (!name) return ok(Object.entries(c.scripts).map(([id, s]) => ({ id, migration_tag: s.tag })))
  if (q.method === "PUT" && !act) {
    const form = await new Response(body, { headers: { "content-type": q.headers["content-type"] } }).formData(), d = JSON.parse(await form.get("metadata").text()), old = w?.bindings ?? [], keep = d.keep_bindings ?? []
    if ((d.migrations?.old_tag ?? undefined) !== (d.migrations ? w?.tag : undefined)) return no(412, 10079, "migration tag precondition failed")
    c.scripts[name] = { ...w, on: w?.on, times: (w?.times ?? 0) + 1, tag: d.migrations?.new_tag ?? w?.tag, d, code: await form.get(d.main_module).text(), bindings: [...d.bindings, ...old.filter((b) => keep.includes(b.type) && !d.bindings.some((x) => x.name === b.name))] }; return ok({ id: name })
  }
  if (!w) return missing()
  if (act === "settings") return ok({ bindings: w.bindings.map(({ text, ...b }) => (b.type === "secret_text" ? b : { ...b, text })) })
  if (act === "subdomain") { w.on = json().enabled; return ok({ enabled: w.on }) }
  if (act === "domains" && more === "records") { const x = json(); assert.equal(x.override_existing_origin || x.override_existing_dns_record, false); for (const o of x.origins) c.domains.push({ hostname: o.hostname, service: name }); return ok([]) }
  return no(404, 7003, `no route ${q.method} ${path}`)
})
await new Promise((r) => cloudflare.listen(0, "127.0.0.1", r)); const cf = `http://127.0.0.1:${cloudflare.address().port}`

execFileSync(process.execPath, [join(ROOT, "site/build.mjs")], { stdio: "ignore" })
// (its own settings, without the build, which was just done, and the domain)
const settings = join(home, "wrangler.jsonc"); writeFileSync(settings, readFileSync(join(ROOT, "site/wrangler.jsonc"), "utf8").replace(/^ {2}"(build|routes)".*$/gm, "").replace('"worker.js"', JSON.stringify(join(ROOT, "site/worker.js"))).replace('"./public"', JSON.stringify(join(ROOT, "site/public"))))
const vars = { CLIENT_ID: CLIENT, PUBLIC: "yes", CF_API: `${cf}/client/v4`, CF_AUTH: `${cf}/oauth2` }
const dev = spawn(process.execPath, [join(ROOT, "node_modules/wrangler/bin/wrangler.js"), "dev", "--config", settings, "--port", String(port), "--inspector-port", String(await freePort()), "--local", "--persist-to", home, ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { env: { PATH: process.env.PATH, HOME: home, WRANGLER_SEND_METRICS: "false" }, stdio: ["ignore", "pipe", "pipe"], detached: true }); let log = ""; for (const s of [dev.stdout, dev.stderr]) s.on("data", (d) => { log += d })
process.on("exit", () => { try { process.kill(-dev.pid, "SIGKILL") } catch {} rmSync(home, { recursive: true, force: true }) })
let browser
try {
  for (let i = 0; !(await fetch(site).then((r) => r.ok, () => false)); i++) { if (i > 100 || dev.exitCode !== null) assert.fail("the website doesn't start"); await wait(200) }

  // the Worker passes on what a deploy needs, for its own pages, and nothing else
  const own = { "sec-fetch-site": "same-origin", authorization: "Bearer tok" }, ask = (path, o = {}) => fetch(site + path, { headers: own, ...o }).then((r) => r.status); fresh()
  assert.deepEqual([await ask("/cf/api/accounts"), await ask("/cf/api/accounts", { headers: { ...own, "sec-fetch-site": "cross-site" } }), await ask("/cf/api/accounts", { headers: { "sec-fetch-site": "same-origin" } }), await ask("/cf/api/user"), await ask(`/cf/api/accounts/${A}/workers/scripts/x`, { method: "DELETE" }), await ask("/cf/api/accounts/../user"), await ask(`/cf/api/accounts/${A}%2f..%2fuser`), await ask("/cf/token", { method: "POST", body: new URLSearchParams({ client_id: "other" }) })], [200, 403, 401, 404, 404, 404, 404, 400]); pass("passes on what a deploy needs, and nothing else")

  browser = await chromium.launch(); const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, permissions: ["clipboard-read", "clipboard-write"] }), page = await context.newPage(), errors = []; page.setDefaultTimeout(15000); page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error" && !/404|409|401/.test(m.text())) errors.push(m.text()) })
  const shot = (n) => process.env.SHOTS && page.screenshot({ path: join(process.env.SHOTS, `${n}.png`), fullPage: true }), probed = []; let up = true
  await context.route(/^https:\/\/(check-\w+\.|.*workers\.dev)/, (r) => { probed.push(new URL(r.request().url()).host); return up ? r.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" }, json: { error: { code: "not_found", message: "no route" } } }) : r.abort() })
  const start = async (where) => { await page.goto(`${site}/deploy/`); await page.waitForSelector("#start"); await page.click(`#start label:has([value=${where}])`); await page.click("#start .main") }, ready = () => page.waitForSelector("text=Your relay is ready"), relayCode = readFileSync(join(ROOT, "cli/relay/worker.js"), "utf8"), bound = (n, b) => c.scripts[n].bindings.find((x) => x.name === b)

  // from the home page, on a domain
  await page.goto(site); await page.click("a.go >> nth=0"); await page.waitForSelector("#start"); await shot("deploy-start"); await page.click("#start .main"); await page.waitForSelector("#choose"); assert.equal(scope, "account.read workers-scripts.write zone.read workers-routes.write dns.write"); assert.equal(page.url(), `${site}/deploy/`); assert.equal(await page.isVisible("#q-account"), false); await shot("deploy-choose")
  await page.click("#choose .main"); await ready(); await shot("deploy-done"); const w = c.scripts.anontun, password = await page.inputValue("#password")
  assert.match(password, /^[0-9a-f]{48}$/); assert.equal(bound("anontun", "OWNER_PASSWORD").text, password); assert.equal(bound("anontun", "TUNNEL_HOST").text, "tunnel.example.com"); assert.equal(w.code, relayCode); assert.equal(w.tag, "v2"); assert.equal(w.on, undefined); assert.equal(w.d.observability.enabled, false)
  assert.deepEqual([c.domains, c.routes, c.dns.map(({ type, name, content, proxied }) => ({ type, name, content, proxied }))], [[{ hostname: "tunnel.example.com", service: "anontun" }], [{ pattern: "*.tunnel.example.com/*", script: "anontun" }], [{ type: "A", name: "*.tunnel.example.com", content: "192.0.2.1", proxied: true }]]); assert.equal(await page.getAttribute("#open", "href"), "https://tunnel.example.com"); assert.ok(probed.every((h) => /^check-\w{8}\.tunnel\.example\.com$/.test(h)))
  await page.click("#copy"); assert.equal(await page.evaluate(() => navigator.clipboard.readText()), password); for (let i = 0; !revoked.length && i < 50; i++) await wait(50); assert.deepEqual(revoked, ["tok"]); assert.equal(await page.evaluate(() => JSON.stringify([{ ...sessionStorage }, { ...localStorage }, document.cookie])), '[{},{},""]'); pass("on a domain: address, route, DNS record, password; the access is given back")

  // again: brought up to date, everything stays, and nothing is added twice; a new password when asked for
  await start("domain"); await page.waitForSelector("#choose"); await page.click("#choose .main"); await ready(); assert.equal(bound("anontun", "OWNER_PASSWORD").text, password); assert.equal(await page.isVisible("#secret"), false); assert.equal(c.scripts.anontun.d.migrations, undefined); assert.deepEqual([c.domains.length > 0, c.routes.length, c.dns.length], [true, 1, 1])
  await page.click("#renew"); await page.waitForSelector("#secret"); await ready(); const second = await page.inputValue("#password"); assert.notEqual(second, password); assert.equal(bound("anontun", "OWNER_PASSWORD").text, second); assert.equal(bound("anontun", "TUNNEL_HOST").text, "tunnel.example.com"); pass("again: up to date, the password stays, or a new one")

  // the free address: nothing to choose, no permission for domains, and the admin page's own address
  fresh(); await start("free"); await ready(); assert.equal(scope, "account.read workers-scripts.write"); assert.deepEqual([c.domains, c.routes, c.dns], [[], [], []]); assert.deepEqual([c.scripts.anontun.on, c.scripts["anontun-admin"].on], [true, true]); assert.deepEqual(c.scripts["anontun-admin"].bindings, [{ type: "service", name: "RELAY", service: "anontun", entrypoint: "AdminPage" }]); assert.equal(await page.getAttribute("#open", "href"), "https://anontun-admin.someone.workers.dev"); pass("at a free address")
  // an account that is new to Workers has none yet
  fresh(); c.subdomain = null; await start("free"); await page.fill("#own", "taken"); await page.click("#choose .main"); await page.waitForSelector("text=That free address is taken"); await page.fill("#own", "me"); await page.click("#choose .main"); await ready(); assert.equal(await page.getAttribute("#open", "href"), "https://anontun-admin.me.workers.dev"); pass("an account without a free address gets one")

  // what is there and isn't a relay is left alone
  fresh(); c.scripts.anontun = { bindings: [], times: 1 }; c.dns.push({ name: "tunnel.example.com" }); await start("domain"); await page.waitForSelector("#choose"); await page.click("#choose .main"); await page.waitForSelector("text=already has another Worker called anontun"); await shot("deploy-taken"); await page.fill("#name", "relay"); await page.click("#choose .main"); await page.waitForSelector("text=tunnel.example.com is already in use"); await page.fill("#sub", "t"); await page.click("#choose .main"); await ready(); assert.equal(c.scripts.anontun.times, 1); assert.deepEqual(c.domains, [{ hostname: "t.example.com", service: "relay" }])
  fresh(); c.domains.push({ hostname: "tunnel.example.com", service: "shop" }); await start("domain"); await page.waitForSelector("#choose"); await page.click("#choose .main"); await page.waitForSelector("text=is already used by your Worker shop"); assert.deepEqual(c.scripts, {}); pass("another Worker or address is left alone")
  // a relay of before there were passwords gets one
  fresh(); c.scripts.anontun = { tag: "v1", times: 1, bindings: [{ type: "durable_object_namespace", name: "TUNNEL", class_name: "TunnelDO" }] }; await start("free"); await ready(); assert.deepEqual(c.scripts.anontun.d.migrations, { old_tag: "v1", new_tag: "v2", steps: [{ new_sqlite_classes: ["LinksDO"] }] }); assert.equal(bound("anontun", "OWNER_PASSWORD").text, await page.inputValue("#password")); pass("a relay from before gets a password")

  // from another domain: names under the old one are not given out while the new one isn't ready
  fresh(); c.scripts.anontun = { tag: "v2", times: 1, bindings: [{ type: "durable_object_namespace", name: "TUNNEL", class_name: "TunnelDO" }, { type: "secret_text", name: "OWNER_PASSWORD", text: "p" }, { type: "plain_text", name: "TUNNEL_HOST", text: "old.example.com" }] }
  // and no certificate for them: the admin page gets its own address, and tunnels keep the longer one
  await context.route(/^https:\/\/check-/, (r) => r.abort()); const slow = await context.newPage(); slow.setDefaultTimeout(15000); await slow.clock.install(); await slow.goto(`${site}/deploy/`); await slow.click("#start .main"); await slow.waitForSelector("#choose"); await slow.click("#choose .main"); await slow.waitForSelector("text=Waiting for the certificate"); await wait(300); assert.equal(bound("anontun", "TUNNEL_HOST").text, "")
  await slow.clock.fastForward(250_000); await slow.waitForSelector("text=Your relay is ready"); assert.equal(await slow.getAttribute("#open", "href"), "https://anontun-admin.someone.workers.dev"); assert.equal(await slow.isVisible("#later"), true); assert.equal(bound("anontun", "TUNNEL_HOST").text, ""); assert.equal(bound("anontun", "OWNER_PASSWORD").text, "p"); await slow.close(); pass("no certificate for tunnels: an admin page all the same")

  // saying no; a sign-in started elsewhere; several accounts, one without domains
  fresh(); deny = true; await start("free"); await page.waitForSelector("text=You didn't allow access"); await page.goto(`${site}/deploy/?code=code1&state=x`); await page.waitForSelector("text=This sign-in has expired"); assert.deepEqual(c.scripts, {})
  fresh(); c.accounts.push({ id: B, name: "Work" }); await start("domain"); await page.waitForSelector("#q-account"); await page.selectOption("#account", B); await page.waitForSelector("text=have an active domain"); assert.equal(await page.isDisabled("#choose .main"), true); await page.selectOption("#account", A); await page.waitForSelector("#q-domain"); assert.equal(await page.isDisabled("#choose .main"), false); assert.deepEqual(errors, []); pass("said no, another sign-in, several accounts")
  if (process.env.SHOTS) { await page.emulateMedia({ colorScheme: "dark" }); await page.goto(`${site}/deploy/`); await page.waitForSelector("#start"); await shot("deploy-start-dark"); await page.setViewportSize({ width: 390, height: 800 }); await shot("deploy-start-phone") }
  console.log("site: all passed")
} catch (e) { console.error(e.stack, "\n", log.slice(-1200)); await browser?.contexts()[0]?.pages()[0]?.screenshot({ path: join(tmpdir(), "anontun-site-failed.png") }).catch(() => {}); process.exitCode = 1 } finally { await browser?.close(); cloudflare.close(); cloudflare.closeAllConnections(); process.exit() }
