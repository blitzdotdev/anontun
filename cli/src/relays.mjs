// The relays this computer knows, and what their owner does with them: anontun links, anontun admin.
//
// ~/.config/anontun/relays.json, readable by you only: {last, relays: {<name>: {address, account, domain, page, owner, link}}}
//   page   where its admin page is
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
  if (!res.ok) throw Object.assign(new Error(res.status === 401 ? "the admin password saved on this computer is no longer valid. To set a new one: npx anontun deploy --new-password" : x.error?.message ?? `the relay answered ${res.status}`), { status: res.status })
  return x
}
/** The address its links start with: its domain, once it has one. */
const at = (r) => r.domain ? `https://${r.domain}` : r.address
const add = async (r, name) => `${at(r)}/${(await ask(r, "/links", "POST", { name })).secret}`

/** Forgets this computer's link, when the relay doesn't know it any more. */
export const forgetLink = () => keep(saved().last, { link: undefined })
/** This computer's link: the one it has, or a new one, named after it, where the owner's password is kept. */
export async function myLink(name) {
  const s = saved(), key = name ?? s.last, r = s.relays[key]
  if (!r || r.link || !r.owner) return r?.link
  for (let n = 1; ; n++) try { const link = await add(r, `${hostname().split(".")[0]}${n > 1 ? ` ${n}` : ""}`); keep(key, { link }); return link } catch (e) { if (e.status !== 409 || n === 20) throw e }
}

const ago = (t) => { const s = (Date.now() - t) / 1000; for (const [n, w] of [[86400, "day"], [3600, "hour"], [60, "minute"]]) if (s >= n) { const x = Math.floor(s / n); return `${x} ${w}${x === 1 ? "" : "s"} ago` } return "just now" }
/** Whose relay it is: a verb of the owner's needs the password. */
function mine(name) {
  const r = relay(name)
  if (!r) throw new Error(name ? `no relay named ${name} on this computer` : "no relay has been deployed from this computer (npx anontun deploy)")
  if (!r.owner) throw new Error("the admin password isn't saved on this computer. To set a new one: npx anontun deploy --new-password")
  return r
}

export async function links(args) {
  let name; const i = args.indexOf("--name"); if (i >= 0) [, name] = args.splice(i, 2)
  const [verb = "list", ...rest] = args, who = rest.join(" "), r = mine(name), all = await ask(r)
  if (verb === "list") {
    const wide = Math.max(4, ...all.links.map((l) => l.name.length))
    console.log(all.links.length ? all.links.map((l) => `${l.name.padEnd(wide)}   ${l.used ? `last used ${ago(l.used)}` : "never used"}`).join("\n") : "No access links yet. To create one: npx anontun links add <name>")
    for (const t of all.tunnels) console.log(`\nactive: ${t.url}\n        ${all.links.find((l) => l.id === t.link)?.name ?? ""}, opened ${ago(t.opened)}`)
  } else if (verb === "add") {
    if (!who) throw new Error('a name is needed: npx anontun links add <name>, e.g. "Sam\'s laptop"')
    const link = await add(r, who)
    console.log(`Access link for ${who}. Copy it now because you won't be able to see it again. Keep it secret like a password:\n\n  ANONTUN_RELAY=${link}\n`)
  } else if (verb === "revoke" || verb === "remove") {
    const l = all.links.find((l) => l.name.toLowerCase() === who.toLowerCase()); if (!l) throw new Error(`no access link named "${who}" (npx anontun links lists them)`)
    const n = all.tunnels.filter((t) => t.link === l.id).length
    await ask(r, `/links/${l.id}`, "DELETE"); console.log(`Revoked the access link for ${l.name}${n ? ` and closed ${n} tunnel${n === 1 ? "" : "s"}` : ""}.`)
  } else throw new Error(`unknown command: links ${verb} (links, links add <name>, links revoke <name>)`)
}

export async function admin(args) {
  const i = args.indexOf("--name"), r = mine(i >= 0 ? args[i + 1] : undefined)
  if (!r.page) return console.log("This relay has no admin page yet. Run npx anontun deploy to add it.\nUntil then you can use npx anontun links.")
  console.log(`${r.page}\n\n${process.stdout.isTTY ? `Admin password: ${r.owner}` : `The admin password isn't printed outside a terminal. It is saved in ${FILE}`}`)
}
