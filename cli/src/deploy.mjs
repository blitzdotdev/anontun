// anontun deploy: your own relay, on your Cloudflare account, in one command. The relay comes built with this package
// (../relay); wrangler, Cloudflare's own tool, signs in and uploads it. Again: brings it up to this version, the link stays.
//
// The link has a secret in it, and only who has it can open tunnels. It is kept in ~/.config/anontun/relay.json, readable
// by you only, so `anontun <port>` needs nothing else on this computer.
import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import dns from "node:dns/promises"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { createInterface } from "node:readline/promises"
import { fileURLToPath } from "node:url"

const RELAY = join(dirname(fileURLToPath(import.meta.url)), "../relay")
const FILE = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "anontun/relay.json")

const saved = () => { try { return JSON.parse(readFileSync(FILE, "utf8")) } catch { return {} } }
/** The link of the relay deployed last from this computer, if any. */
export const savedLink = () => { const s = saved(); return s.links?.[s.last] }
function keep(name, link, domain) {
  const s = saved()
  mkdirSync(dirname(FILE), { recursive: true })
  writeFileSync(FILE, JSON.stringify({ last: link || !s.last ? name : s.last, links: { ...s.links, ...(link && { [name]: link }) }, ...((domain || s.domains) && { domains: { ...s.domains, ...(domain && { [name]: domain }) } }) }, null, 2) + "\n", { mode: 0o600 })
  chmodSync(FILE, 0o600)
}

/**
 * Runs wrangler. quiet: what it says is for us ({code, out}); else it has this terminal to itself, to ask what it needs
 * to (signing in, a name for the account's workers.dev).
 */
const wrangler = (args, cwd, how) => tool("wrangler@4", process.env.ANONTUN_WRANGLER, args, cwd, how) // (tests have one that is here already)
function tool(name, own, args, cwd, { quiet = false, env = {} } = {}) {
  const [cmd, first] = own ? [process.execPath, [own]] : [process.platform === "win32" ? "npx.cmd" : "npx", ["--yes", name]]
  return new Promise((done, no) => {
    const p = spawn(cmd, [...first, ...args], { cwd, env: { ...process.env, ...env }, stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit", shell: !own && process.platform === "win32" })
    let out = "", err = ""
    p.stdout?.on("data", (d) => { out += d })
    p.stderr?.on("data", (d) => { err += d })
    p.on("error", no)
    p.on("close", (code) => done({ code, out, err }))
  })
}
/** Which Cloudflare account: the one there is, or the one chosen of several. Signs in first when that wasn't done. */
async function account(dir) {
  const who = async () => { const { out } = await wrangler(["whoami", "--json"], dir, { quiet: true }); try { return JSON.parse(out.slice(out.indexOf("{"))) } catch { return {} } }
  let me = await who()
  if (!me.loggedIn) {
    console.log("Sign in to Cloudflare (a free account will do):")
    await wrangler(["login"], dir)
    me = await who()
    if (!me.loggedIn) throw new Error("not signed in to Cloudflare")
  }
  const all = me.accounts ?? [], want = process.env.CLOUDFLARE_ACCOUNT_ID
  if (want || all.length === 1) return want ?? all[0].id
  if (!all.length) throw new Error("this sign-in has no Cloudflare account")
  const list = all.map((a, n) => `  ${n + 1}  ${a.name}  (${a.id})`).join("\n")
  if (!process.stdin.isTTY) throw new Error(`which account? Set CLOUDFLARE_ACCOUNT_ID to one of:\n${list}`)
  const ask = createInterface({ input: process.stdin, output: process.stdout })
  try {
    for (;;) { const a = all[Number(await ask.question(`Which account?\n${list}\n> `)) - 1]; if (a) return a.id }
  } finally { ask.close() }
}

/** Whether a relay answers without its secret; null: no relay answers there (a new one may not yet). */
async function open(address) {
  for (let n = 0; n < 3; n++) {
    const r = await fetch(`${address}/_health`, { signal: AbortSignal.timeout(5000) }).then(async (r) => ({ status: r.status, text: await r.text() }), () => null)
    if (r?.status === 200 && r.text === "ok") return true
    if (r?.status === 404 && r.text.includes("no route")) return false
    await new Promise((r) => setTimeout(r, 1000))
  }
  return null
}

// region a domain of one's own: <domain> for the link, <token>.<domain> for each tunnel

const found = (e) => { if (["ENOTFOUND", "ENODATA"].includes(e.code)) return []; throw e }
const addresses = (host) => dns.resolve4(host).catch(found)
/** The zone a name is in: example.com for tunnel.example.com; null when DNS can't say. */
async function zoneOf(host) {
  for (let at = host; at.includes("."); at = at.slice(at.indexOf(".") + 1)) if (await dns.resolveSoa(at).catch(() => null)) return at
  return null
}
/** Whether a name under the domain gets to the relay, certificate and all. (A new name each time: that there was none a moment ago is remembered.) */
async function named(domain) {
  const host = `check-${randomBytes(4).toString("hex")}.${domain}`
  if (!(await addresses(host)).length) return "no record"
  const r = await fetch(`https://${host}/`, { signal: AbortSignal.timeout(5000) }).then(async (r) => ({ status: r.status, text: await r.text() }), () => null)
  return r?.status === 404 && r.text.includes('"not_found"') ? "ready" : "not yet"
}
async function yes(question) {
  if (!process.stdin.isTTY) return false
  const ask = createInterface({ input: process.stdin, output: process.stdout })
  try { return !/^n/i.test((await ask.question(`${question} [Y/n] `)).trim()) } finally { ask.close() }
}
/** The record that brings every <token>.<domain> to Cloudflare. wrangler may not write those; cf, Cloudflare's other tool, may. */
async function addRecord(domain, dir) {
  const zone = await zoneOf(domain), record = { type: "A", name: `*.${domain}`, content: "192.0.2.1", proxied: true, ttl: 1 }
  if (!zone) return false
  console.log(`\nFor a name for each tunnel, ${zone} needs one DNS record:\n\n  A   *.${domain}   192.0.2.1   proxied\n`)
  if (!await yes("Add it now? (Cloudflare's cf tool does it, and asks you to sign in once more)")) return false
  const cf = (args) => tool("cf@1", process.env.ANONTUN_CF, args, dir)
  if ((await cf(["auth", "login"])).code !== 0) return false
  return (await cf(["dns", "records", "create", "--zone", zone, "--body", JSON.stringify(record)])).code === 0
}
/** Whether names for tunnels work, with what it takes to get there. */
async function names(domain, dir) {
  let is = await named(domain)
  if (is === "no record" && await addRecord(domain, dir)) is = "not yet"
  if (is === "not yet") console.log("Waiting for the certificate (a few minutes at most)…")
  for (const end = Date.now() + Number(process.env.ANONTUN_WAIT ?? 240) * 1000; is === "not yet"; is = await named(domain)) {
    if (Date.now() > end) break
    await new Promise((r) => setTimeout(r, 5000))
  }
  return is
}

// endregion

export async function deploy(args) {
  let name = "anontun", newLink = false, domain
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--name") name = args[++i] ?? ""
    else if (args[i] === "--new-link") newLink = true
    else if (args[i] === "--domain") domain = (args[++i] ?? "").toLowerCase()
    else throw new Error(`deploy has no ${args[i]} (--domain <name>, --name <name>, --new-link)`)
  }
  if (!/^[a-z0-9]([a-z0-9-]{0,52}[a-z0-9])?$/.test(name)) throw new Error("a name is a to z, digits and -")
  if (domain !== undefined && !/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(domain)) throw new Error("a domain is like tunnel.example.com")
  // someone else's site is not taken over: wrangler asks a person, and nobody else
  if (domain && !process.stdin.isTTY && (await addresses(domain)).length && await open(`https://${domain}`) === null) throw new Error(`${domain} is in use, by something that isn't this relay: take another name, or run this yourself in a terminal`)
  domain ??= saved().domains?.[name]
  const [major, minor] = process.versions.node.split(".").map(Number)
  if (major < 22 || (major === 22 && minor < 19)) throw new Error(`deploying needs Node 22.19 or newer (Cloudflare's wrangler does); this is ${process.versions.node}. Tunnels themselves run on 18`)
  if (!existsSync(join(RELAY, "worker.js"))) throw new Error("the relay isn't built here: npm run build, in the repo")

  const dir = mkdtempSync(join(tmpdir(), "anontun-"))
  try {
    writeFileSync(join(dir, "worker.js"), readFileSync(join(RELAY, "worker.js")))
    writeFileSync(join(dir, "wrangler.toml"), readFileSync(join(RELAY, "wrangler.toml"), "utf8")
      .replace(/^name = .*/m, `name = "${name}"`).replace(/^main = .*/m, `main = "worker.js"\nworkers_dev = true${domain ? `\nroutes = [{ pattern = "${domain}", custom_domain = true }, "*.${domain}/*"]` : ""}`))

    console.log("Asking Cloudflare what is there…")
    const env = { CLOUDFLARE_ACCOUNT_ID: await account(dir), WRANGLER_OUTPUT_FILE_PATH: join(dir, "deployed.ndjson") }
    // which secrets the Worker of this name has, if there is one: a relay that is there keeps its link
    const there = await wrangler(["secret", "list", "--name", name, "--format", "json"], dir, { quiet: true, env })
    const exists = there.code === 0, hasSecret = exists && /"RELAY_SECRET"/.test(there.out)
    if (!exists && !/10007|not found|does not exist/i.test(there.out + there.err)) throw new Error(`Cloudflare didn't say whether there is a Worker ${name}:\n${(there.out + there.err).trim().split("\n").slice(-6).join("\n")}`)
    if (exists && !hasSecret && !newLink) throw new Error(`there is a Worker called ${name} on this account already, without a secret link. If it is your relay from before, --new-link gives it one; else choose another --name`)

    const secret = hasSecret && !newLink ? null : randomBytes(24).toString("hex")
    if (secret) writeFileSync(join(dir, ".relay-secret"), `RELAY_SECRET=${secret}\n`, { mode: 0o600 })
    // (--keep-vars: Cloudflare is told to keep what the Worker has: its secret, and a TUNNEL_HOST set in the dashboard)
    const up = await wrangler(["deploy", "--keep-vars", ...(secret ? ["--secrets-file", ".relay-secret"] : [])], dir, { env })
    if (up.code !== 0) throw new Error("the deploy failed (above is why)")
    const said = existsSync(env.WRANGLER_OUTPUT_FILE_PATH) ? readFileSync(env.WRANGLER_OUTPUT_FILE_PATH, "utf8") : "", address = /https:\/\/[a-z0-9.-]+\.workers\.dev/.exec(said)?.[0]
    if (!address) throw new Error("it is deployed, but Cloudflare gave it no workers.dev address: turn that on for it in the dashboard, then run this again with --new-link")

    if (secret) keep(name, `${address}/${secret}`) // at once: nobody shows it again, whatever goes wrong from here

    // the one thing that must not be: a relay anyone can open tunnels on
    if (await open(address)) throw new Error(`the relay at ${address} is open to anyone: it has no secret. Run this again with --new-link`)

    // names for the tunnels only once they work: the relay gives them out from the moment it is told to
    let is = null
    if (domain) {
      is = await names(domain, dir).catch((e) => { console.log(`(${e.message})`); return "not yet" })
      if (is === "ready" && (await wrangler(["deploy", "--keep-vars", "--var", `TUNNEL_HOST:${domain}`], dir, { quiet: true, env })).code !== 0) is = "not yet"
    }

    // its link: with the new secret, or the one it had, when that is known here
    const at = domain ? `https://${domain}` : address, had = [saved().links?.[name], process.env.ANONTUN_RELAY].find((l) => l && [address, at].includes(l.slice(0, l.lastIndexOf("/"))))
    const known = secret ?? had?.slice(had.lastIndexOf("/") + 1), link = known && `${at}/${known}`
    keep(name, link, domain)
    const tunnels = !domain ? "" : is === "ready" ? `\nTunnels are https://<token>.${domain}/\n`
      : `\nTunnels are ${at}/t/<token>/ for now. For https://<token>.${domain}/: ${is === "no record" ? `add the DNS record  A  *.${domain}  192.0.2.1  proxied, then` : "it doesn't answer yet (its certificate takes a while):"} run this again.\n`
    console.log(`\nYour relay is ${secret ? "up" : "up to date"}: ${at}\n${tunnels}${!link ? "\nIts link has the secret it had, which isn't known on this computer (--new-link makes a new one).\n" : `\nOn this computer:\n\n  npx anontun 3000\n\n${process.stdout.isTTY
      ? `Anywhere else (another computer, your agents' environment), set this first:\n\n  ANONTUN_RELAY=${link}\n\nWho has that link can open tunnels on your account: keep it like a password.`
      : `Anywhere else, set ANONTUN_RELAY to its link. It is a secret, so it isn't printed here: it is in ${FILE}`}\n`}`)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
