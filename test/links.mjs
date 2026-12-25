#!/usr/bin/env node
// A relay with an owner: links (made, used, taken away), the open tunnels, and the owner's page, in a browser when
// Playwright is there. Real relay (wrangler dev), real CLI.
//   node test/links.mjs
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { createRequire } from "node:module"
import net from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), ".."), WRANGLER = process.env.WRANGLER ?? join(ROOT, "node_modules/wrangler/bin/wrangler.js"), home = mkdtempSync(join(tmpdir(), "anontun-links-"))
const OWNER = "0123456789abcdef".repeat(3), wait = (ms) => new Promise((r) => setTimeout(r, ms)), pass = (what) => console.log(`PASS  links: ${what}`)
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)) }) })
const until = async (what, f, ms = 20000) => { for (const end = Date.now() + ms; ;) { const x = await f(); if (x) return x; if (Date.now() > end) assert.fail(`waited for: ${what}`); await wait(150) } }
const started = []; process.on("exit", () => { for (const p of started) try { process.kill(-p.pid, "SIGKILL") } catch {} ; rmSync(home, { recursive: true, force: true }) })
const run = (args, env) => { const p = spawn(process.execPath, args, { cwd: home, env: { PATH: process.env.PATH, HOME: home, WRANGLER_SEND_METRICS: "false", ...env }, stdio: ["ignore", "pipe", "pipe"], detached: true }); started.push(p); p.out = ""; for (const s of [p.stdout, p.stderr]) s.on("data", (d) => { p.out += d }); p.gone = new Promise((r) => p.on("close", (code) => { p.code = code; r(code) })); return p }

const port = await freePort(), relay = `http://localhost:${port}`, sawAtOrigin = []
const origin = http.createServer((q, r) => { sawAtOrigin.push(JSON.stringify([q.url, q.headers])); r.setHeader("content-type", "text/html"); r.end("<h1>from the origin</h1>") }); await new Promise((r) => origin.listen(0, "127.0.0.1", r))
// (names for tunnels under localhost, as on a domain: so the relay's own host serves none, and has the page)
const dev = run([WRANGLER, "dev", "--config", join(ROOT, "relay/wrangler.toml"), "--port", String(port), "--inspector-port", String(await freePort()), "--local", "--persist-to", join(home, "state"), "--var", `OWNER_PASSWORD:${OWNER}`, "--var", "TUNNEL_HOST:localhost"], { WRANGLER_REGISTRY_PATH: join(home, "registry") })
const get = (path, { method = "GET", headers = {}, body } = {}) => new Promise((ok, no) => { const q = http.request({ host: "127.0.0.1", port, path, method, headers: { host: `localhost:${port}`, ...headers } }, (r) => { let t = ""; r.on("data", (d) => { t += d }); r.on("end", () => { let json; try { json = JSON.parse(t) } catch {} ok({ status: r.statusCode, headers: r.headers, text: t, json }) }) }); q.on("error", no); q.end(body) })
const api = (path = "", method = "GET", body, headers = { authorization: `Bearer ${OWNER}` }) => get(`/admin/api${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: body && JSON.stringify(body) })
const open = async (link, transport) => { const p = run([join(ROOT, "cli/src/cli.mjs"), "--relay", link, `http://127.0.0.1:${origin.address().port}`], { ANONTUN_TRANSPORT: transport }); p.url = await until("a tunnel", () => /\n\s+(https:\/\/\S+)\n/.exec(p.out)?.[1] ?? (p.code !== undefined && assert.fail(p.out))); p.token = new URL(p.url).hostname.split(".")[0]; p.get = () => get("/hello", { headers: { host: `${p.token}.localhost:${port}` } }); return p }
let browser
try {
  await until("the relay", () => get("/_health").then((r) => r.status === 404, () => false), 60000)

  // closed to who has no link; and the owner's password is not one
  const closed = []; for (const p of ["/_health", "/_connect/sse", "/wrong/_connect/sse", `/${"a".repeat(48)}/_connect/sse`, `/${OWNER}/_connect/sse`, "/admins"]) closed.push((await get(p)).status); closed.push((await get("/_respond/zzzzzzzzzzzz", { method: "POST", body: "{}" })).status)
  assert.deepEqual(closed, closed.map(() => 404)); assert.deepEqual([(await api("", "GET", undefined, {})).status, (await api("", "GET", undefined, { authorization: "Bearer nope" })).status], [401, 401])
  const none = run([join(ROOT, "cli/src/cli.mjs"), "--relay", relay, "1"]); assert.equal(await none.gone, 1); assert.match(none.out, /relay answered 404/); pass("nothing without a link")

  // made: shown once, kept as a hash; a name is one link's
  const sam = (await api("/links", "POST", { name: " Sam " })).json, mac = (await api("/links", "POST", { name: "my Mac" })).json; assert.match(sam.secret, /^[0-9a-f]{48}$/); assert.equal(sam.name, "Sam")
  assert.equal((await api("/links", "POST", { name: "sam" })).status, 409); assert.equal((await api("/links", "POST", { name: "" })).status, 400); let l = await api(); assert.ok(!l.text.includes(sam.secret)); assert.deepEqual(l.json.links.map((x) => [x.name, x.used]), [["Sam", null], ["my Mac", null]]); pass("made, and never shown again")

  // used: each with its own, both ways of connecting; the list says whose is open
  const a = await open(`${relay}/${sam.secret}`, "ws"), b = await open(`${relay}/${sam.secret}`, "sse"), c = await open(`${relay}/${mac.secret}`, "ws")
  for (const t of [a, b, c]) { const r = await t.get(); assert.equal(r.status, 200, r.text); assert.ok(!t.url.includes(sam.secret)) } assert.ok(!sawAtOrigin.join().includes(sam.secret))
  l = (await until("three open", async () => { const { json } = await api(); return json.tunnels.length === 3 && json })); assert.deepEqual(l.tunnels.map((t) => [t.token, t.link]).sort(), [[a.token, sam.id], [b.token, sam.id], [c.token, mac.id]].sort()); assert.ok(l.links.every((x) => x.used > Date.now() - 60000)); assert.deepEqual(l.tunnels.map((t) => t.n).sort(), [1, 2, 3]); pass("used, over WebSocket and SSE; the list says whose is open")
  // on the relay's own host there is no tunnel
  const moved = await get(`/t/${a.token}/x?y=1`); assert.deepEqual([moved.status, moved.headers.location], [307, `https://${a.token}.localhost/x?y=1`])

  // taken away: what it opened ends, and says why; the other goes on
  assert.equal((await api(`/links/${sam.id}`, "DELETE")).status, 200); assert.deepEqual(await Promise.all([a.gone, b.gone]), [1, 1]); for (const t of [a, b]) assert.match(t.out, /its access link was revoked/)
  assert.deepEqual([(await a.get()).status, (await b.get()).status, (await c.get()).status], [503, 503, 200]); assert.equal((await get(`/${sam.secret}/_health`)).status, 404); assert.equal((await api(`/links/${sam.id}`, "DELETE")).status, 404)
  assert.equal((await api(`/tunnels/${c.token}`, "DELETE")).status, 200); assert.equal(await c.gone, 1); assert.match(c.out, /closed by the relay's admin/); assert.equal((await get(`/${mac.secret}/_health`)).text, "ok"); assert.deepEqual((await api()).json.tunnels, []); pass("taken away: its tunnels end and say why, others go on")

  // from the terminal, where the owner's password is kept: this computer gets a link by itself
  mkdirSync(join(home, ".config/anontun"), { recursive: true }); const kept = join(home, ".config/anontun/relays.json"); writeFileSync(kept, JSON.stringify({ last: "x", relays: { x: { address: relay, owner: OWNER } } }))
  const say = async (...args) => { const p = run([join(ROOT, "cli/src/cli.mjs"), ...args]); await p.gone; return p }
  const self = run([join(ROOT, "cli/src/cli.mjs"), String(origin.address().port)]); await until("its own tunnel", () => /https:\/\/\S+/.exec(self.out)); assert.match(JSON.parse(readFileSync(kept)).relays.x.link, /[0-9a-f]{48}$/)
  const made = await say("links", "add", "cloud", "sessions"); const link = /ANONTUN_RELAY=(\S+)/.exec(made.out)[1]; assert.equal((await fetch(`${link}/_health`)).status, 200); const list = await say("links"); assert.match(list.out, /my Mac +last used/); assert.match(list.out, /cloud sessions/); assert.match(list.out, /active: https:/); assert.ok(!list.out.includes(link.split("/").pop()))
  assert.match((await say("links", "revoke", "Cloud Sessions")).out, /Revoked the access link for cloud sessions/); assert.equal((await fetch(`${link}/_health`)).status, 404); assert.match((await say("links", "revoke", "nobody")).out, /no access link named/); assert.match((await say("admin")).out, /no admin page yet/); pass("anontun links: add, list, revoke; this computer's own is made when it is needed")

  // this computer's own link was revoked: said, and the next time there is a new one
  { const s = JSON.parse(readFileSync(kept)), was = s.relays.x.link; s.relays.x.link = `${relay}/${"f".repeat(48)}`; writeFileSync(kept, JSON.stringify(s)); const p = run([join(ROOT, "cli/src/cli.mjs"), String(origin.address().port)]); assert.equal(await p.gone, 1); assert.match(p.out, /access link was revoked/); assert.equal(JSON.parse(readFileSync(kept)).relays.x.link, undefined)
    const q = run([join(ROOT, "cli/src/cli.mjs"), String(origin.address().port)]); await until("a new link", () => /https:\/\/\S+/.exec(q.out)); assert.notEqual(JSON.parse(readFileSync(kept)).relays.x.link, was); q.kill("SIGINT"); await q.gone; await until("one tunnel", async () => (await api()).json.tunnels.length === 1) }
  pass("a revoked link of this computer is made again")

  // the page
  const page0 = await get("/admin"); assert.equal(page0.status, 200); assert.match(page0.headers["content-security-policy"], /frame-ancestors 'none'/); assert.equal((await get("/admin", { headers: { host: `127.0.0.1:${port}` } })).status, 404) // not where tunnels are served
  const root = await get("/"); assert.equal(root.status, 302); assert.equal(root.headers.location, `${relay}/admin`); assert.equal((await get("/", { headers: { host: `127.0.0.1:${port}` } })).status, 404); assert.equal((await get("/_health")).status, 404)
  const login = await api("/session", "POST", { password: OWNER }, { origin: relay }), cookie = login.headers["set-cookie"][0].split(";")[0]; assert.match(login.headers["set-cookie"][0], /^__Host-.*HttpOnly; Secure; SameSite=Strict/); assert.equal((await api("", "GET", undefined, { cookie })).status, 200)
  // a tunnel's page, at a name beside it, has the browser send the cookie: it changes nothing with that
  for (const o of [`http://${self.token ?? "x"}.localhost:${port}`, undefined, "null"]) assert.equal((await api("/links", "POST", { name: "evil" }, { cookie, ...(o && { origin: o }) })).status, 403)
  assert.equal((await api("", "GET", undefined, { cookie: cookie.replace(/=\d/, "=9") })).status, 401); assert.equal((await api("/session", "POST", { password: "nope" }, { origin: relay })).status, 401); assert.equal((await api("", "GET", undefined, { cookie })).headers["access-control-allow-origin"], undefined); pass("the page's sign-in: a tunnel's page can do nothing with it")

  // and at an address of its own, for a relay without a domain: a Worker that only passes requests on
  const door = join(home, "door"), port2 = await freePort(); mkdirSync(door); writeFileSync(join(door, "worker.js"), readFileSync(join(ROOT, "cli/relay/admin.worker.js"))); writeFileSync(join(door, "wrangler.toml"), readFileSync(join(ROOT, "cli/relay/admin.wrangler.toml")))
  const doorDev = run([WRANGLER, "dev", "--config", join(door, "wrangler.toml"), "--port", String(port2), "--inspector-port", String(await freePort()), "--local"], { WRANGLER_REGISTRY_PATH: join(home, "registry") })
  const at = `http://anontun-admin.localhost:${port2}`, through = (path, headers = {}, method = "GET", body) => new Promise((ok, no) => { const q = http.request({ host: "127.0.0.1", port: port2, path, method, headers: { host: `anontun-admin.localhost:${port2}`, "content-type": "application/json", ...headers } }, (r) => { let t = ""; r.on("data", (d) => { t += d }); r.on("end", () => ok({ status: r.statusCode, headers: r.headers, text: t })) }); q.on("error", no); q.end(body && JSON.stringify(body)) })
  await until("the page's own address", () => through("/admin").then((r) => r.status === 200, () => false), 30000); const p2 = await through("/admin"); assert.match(p2.text, /<body data-relay="http:\/\/anontun\.localhost:\d+">/); assert.equal((await through("/")).headers.location, `${at}/admin`)
  assert.equal((await through("/admin/api")).status, 401); assert.equal((await through("/admin/api/session", { origin: relay }, "POST", { password: OWNER })).status, 403); const in2 = await through("/admin/api/session", { origin: at }, "POST", { password: OWNER }); assert.equal(in2.status, 200)
  const c2 = in2.headers["set-cookie"][0].split(";")[0]; assert.match((await through("/admin/api", { cookie: c2 })).text, /my Mac/); assert.equal((await through("/admin/api/links", { cookie: c2, origin: "http://anontun.localhost:1" }, "POST", { name: "evil" })).status, 403); assert.equal((await through("/_connect/sse")).status, 404); pass("the page at an address of its own; a page at the relay's can do nothing there")

  let chromium; try { ({ chromium } = createRequire(import.meta.url)("playwright")) } catch { console.log("SKIP  links: the page in a browser (no Playwright)") }
  if (chromium) {
    browser = await chromium.launch(); const page = await browser.newPage({ viewport: { width: 900, height: 760 } }), errors = [], shot = (n) => process.env.SHOTS && page.screenshot({ path: join(process.env.SHOTS, `${n}.png`) }); page.setDefaultTimeout(8000); page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error" && !/401|409/.test(m.text())) errors.push(m.text()) })
    await page.goto(relay); await page.fill("#password", "wrong"); await page.click("#sign .main"); await page.waitForSelector("text=Incorrect password"); await shot("signin"); await page.fill("#password", OWNER); await page.click("#eye"); assert.equal(await page.getAttribute("#password", "type"), "text"); await page.click("#eye"); await page.focus("#password"); await page.keyboard.press("Enter"); await page.waitForSelector("text=my Mac"); await page.waitForSelector("#tunnels a")
    const make = async (name) => { await page.fill("#whose", name); await page.keyboard.press("Enter") }
    await make("<b>Zoe</b> & co"); await page.waitForSelector("#made pre"); const shown = await page.textContent("#made pre"); assert.match(shown, new RegExp(`^ANONTUN_RELAY=${relay}/[0-9a-f]{48}$`)); assert.equal((await fetch(`${shown.slice(14)}/_health`)).status, 200); await page.waitForSelector("#links >> text=<b>Zoe</b> & co"); await shot("made")
    await make("MY MAC"); await page.waitForSelector("text=already exists"); assert.equal(await page.evaluate(() => document.fonts.check("16px Inter") && [...document.fonts].some((f) => f.status === "loaded")), true)
    const art = () => page.$eval("#tunnels .show > svg", (e) => e.outerHTML), drawn = await art(); await page.reload(); await page.waitForSelector("text=my Mac"); assert.equal(await art(), drawn); assert.ok(!(await page.content()).includes(shown.slice(-48))); assert.equal(await page.isVisible("#made"), false)
    await page.click("#tunnels [aria-label^=Close]"); assert.equal(self.exitCode, null); await page.click("text=Close tunnel?"); await page.waitForSelector("text=No active tunnels"); assert.equal(await self.gone, 1)
    const zoe = page.locator("#links li", { hasText: "Zoe" }); await zoe.locator("button").click(); await zoe.locator("text=Revoke link?").click(); await page.waitForFunction(() => !document.querySelector("#links").textContent.includes("Zoe")); assert.equal((await fetch(`${shown.slice(14)}/_health`)).status, 404); await shot("list")
    await page.click("text=Sign out"); await page.waitForSelector("#password"); await page.reload(); await page.waitForSelector("#password"); assert.deepEqual(errors, []); pass("the page, in a browser")
  }
  console.log("links: all passed")
} catch (e) { console.error(e.stack, "\n", dev.out.slice(-1500)); process.exitCode = 1 } finally { await browser?.close(); origin.close(); origin.closeAllConnections(); process.exit() }
