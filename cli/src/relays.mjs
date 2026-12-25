// The relays this computer knows, and what their owner does with them: anontun links, anontun admin.
//
// ~/.config/anontun/relays.json, readable by you only: {last, relays: {<name>: {address, domain, page, owner, link}}}
//   owner  the owner's password (anontun deploy made it here)      link  this computer's own link to open tunnels with
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir, hostname } from "node:os"
import { dirname, join } from "node:path"

export const FILE = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "anontun/relays.json")
export const saved = () => { try { return JSON.parse(readFileSync(FILE, "utf8")) } catch { return { relays: {} } } }
export const relay = (name) => { const s = saved(); return s.relays[name ?? s.last] }
export function keep(name, what) {
  const s = saved()
  s.relays[name] = { ...s.relays[name], ...what }; s.last = name
  mkdirSync(dirname(FILE), { recursive: true })
  writeFileSync(FILE, JSON.stringify(s, null, 2) + "\n", { mode: 0o600 })
  chmodSync(FILE, 0o600)
}

/** Asks a relay, as its owner. */
export async function ask(r, path = "", method = "GET", body) {
  const res = await fetch(`${r.address}/admin/api${path}`, { method, headers: { authorization: `Bearer ${r.owner}`, ...(body && { "content-type": "application/json" }) }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000) })
    .catch((e) => { throw new Error(`${r.address} can't be reached (${e.cause?.message ?? e.message})`) })
  const x = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(res.status === 401 ? "the owner's password kept here is not this relay's any more: npx anontun deploy --new-password makes a new one" : x.error?.message ?? `the relay answered ${res.status}`), { status: res.status })
  return x
}
/** The address its links start with: its domain, once it has one. */
const at = (r) => r.domain ? `https://${r.domain}` : r.address
const add = async (r, name) => `${at(r)}/${(await ask(r, "/links", "POST", { name })).secret}`

/** This computer's link: the one it has, or a new one, named after it, where the owner's password is kept. */
export async function myLink(name) {
  const s = saved(), key = name ?? s.last, r = s.relays[key]
  if (!r || r.link || !r.owner) return r?.link
  for (let n = 1; ; n++) try { const link = await add(r, `${hostname().split(".")[0]}${n > 1 ? ` ${n}` : ""}`); keep(key, { link }); return link } catch (e) { if (e.status !== 409 || n === 20) throw e }
}

const ago = (t) => { if (!t) return "never"; const s = (Date.now() - t) / 1000; for (const [n, w] of [[86400, "day"], [3600, "hour"], [60, "minute"]]) if (s >= n) { const x = Math.floor(s / n); return `${x} ${w}${x === 1 ? "" : "s"} ago` } return "just now" }
/** Whose relay it is: a verb of the owner's needs the password. */
function mine(name) {
  const r = relay(name)
  if (!r) throw new Error(name ? `no relay ${name} is known on this computer` : "no relay was deployed from this computer (npx anontun deploy)")
  if (!r.owner) throw new Error("its owner's password isn't known on this computer: npx anontun deploy --new-password makes a new one")
  return r
}

export async function links(args) {
  let name; const i = args.indexOf("--name"); if (i >= 0) [, name] = args.splice(i, 2)
  const [verb = "list", ...rest] = args, who = rest.join(" "), r = mine(name), all = await ask(r)
  if (verb === "list") {
    const wide = Math.max(4, ...all.links.map((l) => l.name.length))
    console.log(all.links.length ? all.links.map((l) => `${l.name.padEnd(wide)}   used ${ago(l.used)}`).join("\n") : "No links yet: npx anontun links add <whose it is>")
    for (const t of all.tunnels) console.log(`\nopen: ${t.url}\n      ${all.links.find((l) => l.id === t.link)?.name ?? ""}, opened ${ago(t.opened)}`)
  } else if (verb === "add") {
    if (!who) throw new Error('links add <whose it is>, like "Sam" or "cloud sessions"')
    const link = await add(r, who)
    console.log(`A link for ${who}. It isn't shown again; keep it like a password:\n\n  ANONTUN_RELAY=${link}\n`)
  } else if (verb === "remove") {
    const l = all.links.find((l) => l.name.toLowerCase() === who.toLowerCase()); if (!l) throw new Error(`no link is named ${who || "that"} (npx anontun links)`)
    const n = all.tunnels.filter((t) => t.link === l.id).length
    await ask(r, `/links/${l.id}`, "DELETE"); console.log(`${l.name}'s link opens nothing any more${n ? `, and ${n === 1 ? "its tunnel is" : `its ${n} tunnels are`} closed` : ""}.`)
  } else throw new Error(`links has no ${verb} (links, links add <whose>, links remove <whose>)`)
}

export async function admin(args) {
  const i = args.indexOf("--name"), r = mine(i >= 0 ? args[i + 1] : undefined)
  if (!r.page) return console.log("This relay has no page: it needs a domain, where each tunnel has a name of its own (npx anontun deploy --domain tunnel.example.com).\nUntil then: npx anontun links")
  console.log(`https://${r.domain}/admin\n\n${process.stdout.isTTY ? `The owner's password: ${r.owner}` : `The owner's password is a secret, so it isn't printed here: it is in ${FILE}`}`)
}
