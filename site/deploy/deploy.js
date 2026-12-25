// Deploy with Cloudflare: what `anontun deploy` does (cli/src/deploy.mjs), from this page. The visitor signs in to Cloudflare (OAuth with
// PKCE: https://developers.cloudflare.com/fundamentals/oauth/), and the token stays in this page's memory until it is given back.
const $ = (s) => document.querySelector(s), wait = (s) => new Promise((r) => setTimeout(r, s * 1000))
const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("")
const show = (...ids) => { for (const id of ["start", "choose", "work", "soon"]) $(`#${id}`).hidden = !ids.includes(id) }
const wrong = (text) => { $("#wrong").textContent = text ?? ""; $("#wrong").hidden = !text }

// region signing in

// only what is needed: nothing about domains for a free address
const SCOPES = { free: ["account.read", "workers-scripts.write"], domain: ["account.read", "workers-scripts.write", "zone.read", "workers-routes.write", "dns.write"] }
const ASKS = { free: "Cloudflare will ask if we can see your accounts and deploy Workers. We only use this to set up your relay.", domain: "Cloudflare will ask if we can see your accounts and domains, deploy Workers and add DNS records. We only use this to set up your relay." }
const config = await fetch("/cf/config").then((r) => r.json()).catch(() => ({})), here = `${location.origin}/deploy/`
let token = ""

async function signIn(where) {
  const verifier = hex(32), state = hex(16), hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))
  sessionStorage.setItem("deploy", JSON.stringify({ verifier, state, where }))
  location.assign(`${config.authorize}?${new URLSearchParams({ response_type: "code", client_id: config.clientId, redirect_uri: here, scope: SCOPES[where].join(" "), state, code_challenge: btoa(String.fromCharCode(...hash)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", ""), code_challenge_method: "S256" })}`)
}
/** Back from Cloudflare: where it should be, or null when this isn't that. */
async function signedIn() {
  const q = new URLSearchParams(location.search), was = JSON.parse(sessionStorage.getItem("deploy") ?? "null")
  if (!q.has("state") && !q.has("error")) return null
  history.replaceState(null, "", here); sessionStorage.removeItem("deploy")
  if (!was || q.get("state") !== was.state) throw new Error("This sign-in has expired. Please start again.")
  if (q.has("error")) throw new Error(q.get("error") === "access_denied" ? "You didn't allow access. Nothing was changed." : `Cloudflare said: ${q.get("error_description") ?? q.get("error")}`)
  const r = await fetch("/cf/token", { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code: q.get("code"), redirect_uri: here, client_id: config.clientId, code_verifier: was.verifier }) }), x = await r.json().catch(() => ({}))
  if (!x.access_token) throw new Error(`The sign-in didn't work${x.error_description ? `: ${x.error_description}` : ""}. Please start again.`)
  token = x.access_token
  return was.where
}
const signOut = () => { const t = token; token = ""; return t && fetch("/cf/revoke", { method: "POST", body: new URLSearchParams({ token: t, client_id: config.clientId }), keepalive: true }).catch(() => {}) }

// endregion
// region Cloudflare's API

async function cf(path, method = "GET", body) {
  const r = await fetch(`/cf/api${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body && !(body instanceof FormData) && { "content-type": "application/json" }) }, body: body && !(body instanceof FormData) ? JSON.stringify(body) : body })
  const x = await r.json().catch(() => ({})), e = x.errors?.[0]
  if (!r.ok || x.success === false) throw Object.assign(new Error(e?.message ?? `Cloudflare answered ${r.status}`), { code: e?.code, status: r.status })
  return x
}
const get = async (path) => (await cf(path)).result
const orNull = (codes) => (e) => { if (codes.includes(e.code) || e.status === 404) return null; throw e }
async function all(path) { const list = []; for (let page = 1; ; page++) { const x = await cf(`${path}${path.includes("?") ? "&" : "?"}per_page=50&page=${page}`); list.push(...x.result); if (page >= (x.result_info?.total_pages ?? 1)) return list } }

// endregion
// region the deploy

let where, accounts = [], zones = [], password = null // password: one made here, which nobody shows again
const files = {}, file = async (name) => files[name] ??= await fetch(`/relay/${name}`).then((r) => { if (!r.ok) throw new Error("The relay couldn't be downloaded"); return r.text() })
const isDoor = (bindings, name) => bindings.some((b) => b.type === "service" && b.service === name)
class Taken extends Error {} // something else is there: another name or address is needed

async function upload(account, name, code, metadata) {
  const form = new FormData()
  form.set("metadata", new Blob([JSON.stringify({ main_module: "worker.js", observability: { enabled: false }, ...metadata })], { type: "application/json" }))
  form.set("worker.js", new Blob([code], { type: "application/javascript+module" }), "worker.js")
  await cf(`/accounts/${account}/workers/scripts/${name}`, "PUT", form)
}
/** The relay, with a new admin password if one was made. vars: what it is told besides. */
async function relay(account, name, { vars = {} } = {}) {
  const c = JSON.parse(await file("relay.json")), tag = (await get(`/accounts/${account}/workers/scripts`)).find((s) => s.id === name)?.migration_tag, done = c.migrations.findIndex((m) => m.tag === tag), left = c.migrations.slice(done + 1)
  await upload(account, name, await file("worker.js"), {
    compatibility_date: c.compatibility_date, compatibility_flags: c.compatibility_flags, keep_bindings: ["plain_text", "json", "secret_text", "secret_key"],
    bindings: [...c.durable_objects.map((d) => ({ type: "durable_object_namespace", ...d })), ...(password ? [{ type: "secret_text", name: "OWNER_PASSWORD", text: password }] : []), ...Object.entries(vars).map(([name, text]) => ({ type: "plain_text", name, text }))],
    ...(left.length && { migrations: { ...(done >= 0 && { old_tag: tag }), new_tag: left.at(-1).tag, steps: left.map(({ tag, ...step }) => step) } }),
  })
}
const record = async (zone, name) => (await get(`/zones/${zone.id}/dns_records?name.exact=${encodeURIComponent(name)}`)).find((r) => r.name === name)
/** What a Worker of this name has, or null when there is none. */
const bindings = async (account, name) => (await get(`/accounts/${account}/workers/scripts/${name}/settings`).catch(orNull([10007])))?.bindings ?? null

/** Whether an address answers as a relay does: with a 404 of its own. (Its errors may be read from any page.) */
const answers = (url) => fetch(url, { cache: "no-store", signal: AbortSignal.timeout(6000) }).then(async (r) => r.status === 404 && (await r.text()).includes('"not_found"'), () => false)
async function until(url, seconds) { for (const end = Date.now() + seconds * 1000; ;) { if (await answers(url())) return true; if (Date.now() > end) return false; await wait(3) } }

async function step(text, does) {
  const li = document.createElement("li"); li.textContent = text; $("#steps").append(li)
  try { const x = await does(); li.className = "done"; li.prepend($("#icons svg").cloneNode(true)); return x } catch (e) { li.className = "failed"; throw e }
}

/** The admin page at an address of its own, <name>-admin (relay/admin): where it is. */
async function door(account, name, own) {
  await step("Adding the admin page", async () => {
    const on = (n) => cf(`/accounts/${account}/workers/scripts/${n}/subdomain`, "POST", { enabled: true, previews_enabled: false }), has = await bindings(account, `${name}-admin`)
    if (has && !isDoor(has, name)) throw new Error(`Your account already has another Worker called ${name}-admin, so the admin page can't be added.`)
    await on(name)
    await upload(account, `${name}-admin`, await file("admin.js"), { compatibility_date: JSON.parse(await file("relay.json")).compatibility_date, bindings: [{ type: "service", name: "RELAY", service: name, entrypoint: "AdminPage" }] })
    await on(`${name}-admin`)
  })
  const page = `https://${name}-admin.${own}.workers.dev`
  await step("Waiting for the new address", async () => { if (!await until(() => `${page}/_health`, 120)) throw new Error("Your relay is deployed but the new address isn't working yet. Try again in a few minutes.") })
  return page
}

async function deploy(renew = false) {
  const account = $("#account").value, name = $("#name").value.trim().toLowerCase(), zone = zones.find((z) => z.id === $("#zone").value), sub = $("#sub").value.trim().toLowerCase(), host = where === "domain" ? `${sub}.${zone.name}` : null
  if (!/^[a-z0-9]([a-z0-9-]{0,52}[a-z0-9])?$/.test(name)) throw new Taken("Worker names can only have letters, numbers and dashes.")
  if (host && !/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/.test(host)) throw new Taken("Addresses can only have letters, numbers and dashes.")
  const free = $("#own").value.trim().toLowerCase()
  if (!$("#q-own").hidden && !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(free)) throw new Taken("Addresses can only have letters, numbers and dashes.")
  $("#steps").replaceChildren(); $("#title").textContent = "Deploying"; for (const id of ["open", "again", "next", "same", "later"]) $(`#${id}`).hidden = true
  show("work")

  let own, page
  const had = await step("Checking your account", async () => {
    const has = await bindings(account, name)
    if (has && !has.some((b) => b.type === "durable_object_namespace" && b.class_name === "TunnelDO")) { $("#q-name").hidden = false; throw new Taken(`Your account already has another Worker called ${name}. Choose another name.`) }
    if (host) {
      const used = (await get(`/accounts/${account}/workers/domains?hostname=${host}`)).find((d) => d.hostname === host)
      if (used && used.service !== name) throw new Taken(`${host} is already used by your Worker ${used.service}. Choose another address.`)
      if (!used && await record(zone, host)) throw new Taken(`${host} is already in use. Choose another address.`)
      own = (await get(`/accounts/${account}/workers/subdomain`).catch(() => null))?.subdomain
    } else {
      const door = await bindings(account, `${name}-admin`)
      if (door && !isDoor(door, name)) { $("#q-name").hidden = false; throw new Taken(`Your account already has another Worker called ${name}-admin. Choose another name.`) }
      own = (await get(`/accounts/${account}/workers/subdomain`).catch(orNull([10007])))?.subdomain
      if (!own && $("#q-own").hidden) { $("#q-own").hidden = false; throw new Taken("Your account doesn't have a free address yet. Choose one to continue.") }
      own ??= (await cf(`/accounts/${account}/workers/subdomain`, "PUT", { subdomain: free }).catch((e) => { throw e.code === 10031 ? new Taken("That free address is taken. Choose another.") : e })).result.subdomain
      $("#q-own").hidden = true
    }
    return has
  })
  // a relay that has a password keeps it, unless a new one is wanted
  if (renew || !had?.some((b) => b.name === "OWNER_PASSWORD")) password ??= hex(24)
  await step(had ? "Updating the relay" : "Uploading the relay", () => relay(account, name, { vars: host && had?.some((b) => b.name === "TUNNEL_HOST" && b.text !== host) ? { TUNNEL_HOST: "" } : {} })) // (names under another domain than before are given out again once they work)
  if (password) { $("#password").value = password; $("#secret").hidden = false } // at once, whatever happens from here

  if (host) {
    await step(`Setting up ${host}`, async () => {
      await cf(`/accounts/${account}/workers/scripts/${name}/domains/records`, "PUT", { override_scope: true, override_existing_origin: false, override_existing_dns_record: false, origins: [{ hostname: host, zone_id: zone.id }] })
      const pattern = `*.${host}/*`, route = (await get(`/zones/${zone.id}/workers/routes`)).find((r) => r.pattern === pattern)
      if (route && route.script !== name) throw new Error(`${pattern} already goes to your Worker ${route.script}`)
      if (!route) await cf(`/zones/${zone.id}/workers/routes`, "POST", { pattern, script: name })
    })
    await step("Adding the DNS record for tunnels", async () => { if (!await record(zone, `*.${host}`)) await cf(`/zones/${zone.id}/dns_records`, "POST", { type: "A", name: `*.${host}`, content: "192.0.2.1", proxied: true, ttl: 1, comment: "anontun: names for tunnels" }) })
    // names for tunnels are given out once they work, not before. (A new name each time: that there was none a moment ago is remembered.)
    if (await step("Waiting for the certificate (this can take a few minutes)", () => until(() => `https://check-${hex(4)}.${host}/`, 240))) { await step("Turning on tunnel addresses", () => relay(account, name, { vars: { TUNNEL_HOST: host } })); page = `https://${host}` }
    // until then tunnels have the relay's address, and the admin page needs another one
    else if (own) { page = await door(account, name, own); $("#later").hidden = false }
    else throw new Error("The certificate isn't ready yet. Try again in a few minutes and it will continue from here.")
  } else page = await door(account, name, own)

  $("#title").textContent = "Your relay is ready"
  $("#open").href = page
  $("#open").hidden = $("#next").hidden = false; $("#same").hidden = !!password
  if (password) signOut()
}
async function run(renew) {
  const leaving = (e) => e.preventDefault(); addEventListener("beforeunload", leaving); wrong()
  try { await deploy(renew) } catch (e) {
    if (e.status === 401 || e.code === 10000) { wrong(`Cloudflare didn't accept that (${e.message}). Please sign in again.`); return show("work", "start") }
    wrong(e.message)
    if (e instanceof Taken) return show("choose")
    $("#title").textContent = "That didn't work"; $("#again").hidden = false
  } finally { removeEventListener("beforeunload", leaving) }
}

// endregion

const options = (select, list) => select.replaceChildren(...list.map((x) => new Option(x.name, x.id)))
async function pickAccount() {
  if (where !== "domain") return
  zones = await all(`/zones?status=active&account.id=${$("#account").value}`); options($("#zone"), zones)
  $("#q-domain").hidden = !zones.length; $("#choose .main").disabled = !zones.length
  wrong(zones.length ? null : "This account doesn't have an active domain. Add one in Cloudflare or start again with a free address.")
}

if (!config.clientId) show("soon")
else {
  const asks = () => { $("#asks").textContent = ASKS[$("#start").where.value] }; asks(); $("#start").onchange = asks
  $("#start").onsubmit = (e) => { e.preventDefault(); signIn($("#start").where.value) }
  $("#account").onchange = () => pickAccount().catch((e) => wrong(e.message))
  $("#choose").onsubmit = (e) => { e.preventDefault(); run() }
  $("#again").onclick = () => run()
  $("#renew").onclick = () => { password = null; run(true) }
  $("#copy").onclick = async () => { $("#password").select(); await navigator.clipboard.writeText($("#password").value); const i = $("#copy svg"), done = $("#icons svg").cloneNode(true); i.replaceWith(done); setTimeout(() => done.replaceWith(i), 1500) }
  addEventListener("pagehide", signOut)
  try {
    where = await signedIn()
    if (!where) show("start")
    else {
      accounts = await all("/accounts"); if (!accounts.length) throw new Error("We couldn't find a Cloudflare account for this login.")
      options($("#account"), accounts); $("#q-account").hidden = accounts.length === 1
      for (const id of ["q-domain", "q-own", "q-name"]) $(`#${id}`).hidden = true
      await pickAccount()
      if (where === "free" && accounts.length === 1) run(); else show("choose") // nothing to ask
    }
  } catch (e) { wrong(e.message); show("start") }
}
