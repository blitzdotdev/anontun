// anontun deploy: your own relay, on your Cloudflare account, in one command. The relay comes built with this package
// (../relay); wrangler, Cloudflare's own tool, signs in and uploads it. Again: brings it up to this version, all its links stay.
//
// The relay has an owner's password from the start, made here and kept on this computer (relays.mjs). With it one makes
// links, and only who has a link can open tunnels.
import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import dns from "node:dns/promises"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { createInterface } from "node:readline/promises"
import { fileURLToPath } from "node:url"
import { FILE, keep, myLink, relay } from "./relays.mjs"

const RELAY = join(dirname(fileURLToPath(import.meta.url)), "../relay")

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
    console.log("Sign in to Cloudflare. A free account is enough.")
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
const wait = (s) => Number(process.env.ANONTUN_WAIT ?? s) * 1000 // (tests don't)
async function yes(question, unless = true) { // unless: what Enter means
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false
  const ask = createInterface({ input: process.stdin, output: process.stdout })
  try { const a = (await ask.question(`${question} ${unless ? "[Y/n]" : "[y/N]"} `)).trim(); return a ? /^y/i.test(a) : unless } finally { ask.close() }
}
/** The record that brings every <token>.<domain> to Cloudflare. wrangler may not write those; cf, Cloudflare's other tool, may. */
async function addRecord(domain, dir) {
  const zone = await zoneOf(domain), record = { type: "A", name: `*.${domain}`, content: "192.0.2.1", proxied: true, ttl: 1 }
  if (!zone) return false
  console.log(`\n${zone} needs one DNS record so each tunnel can have its own subdomain:\n\n  A   *.${domain}   192.0.2.1   proxied\n`)
  if (!await yes("Add it now? You will have to sign in to Cloudflare once more.")) return false
  const cf = (args) => tool("cf@1", process.env.ANONTUN_CF, args, dir)
  if ((await cf(["auth", "login"])).code !== 0) return false
  return (await cf(["dns", "records", "create", "--zone", zone, "--body", JSON.stringify(record)])).code === 0
}
/** Whether names for tunnels work, with what it takes to get there. */
async function names(domain, dir) {
  let is = await named(domain)
  if (is === "no record" && await addRecord(domain, dir)) is = "not yet"
  if (is === "not yet") console.log("Waiting for the certificate. This can take a few minutes…")
  for (const end = Date.now() + wait(240); is === "not yet"; is = await named(domain)) {
    if (Date.now() > end) break
    await new Promise((r) => setTimeout(r, 5000))
  }
  return is
}

// endregion

/**
 * The admin page at an address of its own, <name>-admin, for as long as tunnels have the relay's (relay/admin): where it is, or
 * null. A Worker of that name that is something else is left alone.
 */
async function adminPage(name, address, asked, dir, env) {
  const at = address.replace(`https://${name}.`, `https://${name}-admin.`)
  if (at === address) return null
  const there = await asked
  if (there.code === 0 && relay(name)?.page !== at && await open(at) !== false) { console.log(`\n(No admin page: there is another Worker called ${name}-admin on this account.)`); return null }
  writeFileSync(join(dir, "admin.js"), readFileSync(join(RELAY, "admin.worker.js")))
  writeFileSync(join(dir, "admin.toml"), readFileSync(join(RELAY, "admin.wrangler.toml"), "utf8").replace(/^name = .*/m, `name = "${name}-admin"`).replace(/^main = .*/m, 'main = "admin.js"').replace(/^service = .*/m, `service = "${name}"`))
  const up = await wrangler(["deploy", "--config", "admin.toml"], dir, { quiet: true, env })
  if (up.code === 0) return at
  console.log(`\n(The admin page couldn't be deployed. Until it is, use: npx anontun links)\n${(up.out + up.err).trim().split("\n").slice(-4).join("\n")}`)
  return null
}

/** This computer's link, as soon as a new relay answers. */
async function first(name) {
  for (const end = Date.now() + wait(90); ; ) try { return await myLink(name) } catch { if (Date.now() > end) return; await new Promise((r) => setTimeout(r, 3000)) }
}

export async function deploy(args) {
  let name = "anontun", newPassword = false, domain
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--name") name = args[++i] ?? ""
    else if (args[i] === "--new-password") newPassword = true
    else if (args[i] === "--domain") domain = (args[++i] ?? "").toLowerCase()
    else throw new Error(`deploy has no ${args[i]} (--domain <name>, --name <name>, --new-password)`)
  }
  if (!/^[a-z0-9]([a-z0-9-]{0,52}[a-z0-9])?$/.test(name)) throw new Error("a name is made of lowercase letters, numbers and dashes")
  if (domain !== undefined && !/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(domain)) throw new Error("a domain is like tunnel.example.com")
  // another site is not taken over without a yes. (wrangler asks only when its output is a terminal's, and goes on after a no)
  if (domain && (await addresses(domain)).length && await open(`https://${domain}`) === null && !await yes(`${domain} is already in use by something else. Replace it with the relay?`, false)) throw new Error(`${domain} is in use by something else. Choose another name${process.stdin.isTTY && process.stdout.isTTY ? "" : " or run this in a terminal to replace it"}`)
  domain ??= relay(name)?.domain
  const [major, minor] = process.versions.node.split(".").map(Number)
  if (major < 22 || (major === 22 && minor < 19)) throw new Error(`deploying needs Node 22.19 or newer (Cloudflare's wrangler does); this is ${process.versions.node}. Tunnels themselves run on 18`)
  if (!existsSync(join(RELAY, "worker.js"))) throw new Error("the relay isn't built here: npm run build, in the repo")

  const dir = mkdtempSync(join(tmpdir(), "anontun-")), clean = () => rmSync(dir, { recursive: true, force: true }), stopped = () => { clean(); process.exit(130) }
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, stopped) // the password is in there for a moment
  try {
    writeFileSync(join(dir, "worker.js"), readFileSync(join(RELAY, "worker.js")))
    writeFileSync(join(dir, "wrangler.toml"), readFileSync(join(RELAY, "wrangler.toml"), "utf8")
      .replace(/^name = .*/m, `name = "${name}"`).replace(/^main = .*/m, `main = "worker.js"\nworkers_dev = true${domain ? `\nroutes = [{ pattern = "${domain}", custom_domain = true }, "*.${domain}/*"]` : ""}`))

    console.log("Checking your Cloudflare account…")
    const env = { CLOUDFLARE_ACCOUNT_ID: await account(dir), WRANGLER_OUTPUT_FILE_PATH: join(dir, "deployed.ndjson") }
    // relays are known here by their names: one on another account would lose its password to this one
    const known = relay(name)
    if (known?.account && known.account !== env.CLOUDFLARE_ACCOUNT_ID) throw new Error(`this computer already has a relay called ${name} on another Cloudflare account. Choose another name for this one with --name`)
    // which secrets the Worker of this name has, if there is one: a relay that is there keeps its password
    const ask = (name) => wrangler(["secret", "list", "--name", name, "--format", "json"], dir, { quiet: true, env }), askedAdmin = ask(`${name}-admin`)
    const there = await ask(name)
    const exists = there.code === 0, owned = exists && /"OWNER_PASSWORD"/.test(there.out)
    if (!exists && !/10007|not found|does not exist/i.test(there.out + there.err)) throw new Error(`Cloudflare didn't say whether there is a Worker ${name}:\n${(there.out + there.err).trim().split("\n").slice(-6).join("\n")}`)
    if (exists && !owned && !newPassword && !/"RELAY_SECRET"/.test(there.out)) throw new Error(`there is a Worker called ${name} on this account already, without an admin password. If it is your earlier relay, --new-password sets one; otherwise choose another --name`)

    const owner = owned && !newPassword ? null : randomBytes(24).toString("hex")
    if (owner) writeFileSync(join(dir, ".owner"), `OWNER_PASSWORD=${owner}\n`, { mode: 0o600 })
    // (--keep-vars: Cloudflare is told to keep what the Worker has: its password, and what was set in the dashboard)
    // (names under another domain than before are given out again once they work)
    const up = await wrangler(["deploy", "--keep-vars", ...(domain && known?.domain !== domain ? ["--var", "TUNNEL_HOST:"] : []), ...(owner ? ["--secrets-file", ".owner"] : [])], dir, { env })
    if (up.code !== 0) throw new Error("the deploy failed (above is why)")
    const said = existsSync(env.WRANGLER_OUTPUT_FILE_PATH) ? readFileSync(env.WRANGLER_OUTPUT_FILE_PATH, "utf8") : "", address = /https:\/\/[a-z0-9.-]+\.workers\.dev/.exec(said)?.[0] ?? (domain && `https://${domain}`)
    if (address) keep(name, { address, account: env.CLOUDFLARE_ACCOUNT_ID, ...(owner && { owner }), ...(!exists && { link: undefined }) }) // at once: nobody shows it again, whatever goes wrong from here
    else throw new Error("it is deployed, but Cloudflare gave it no workers.dev address: turn that on for it in the dashboard, then run this again with --new-password")

    // the one thing that must not be: a relay anyone can open tunnels on
    if (await open(address)) throw new Error(`the relay at ${address} is open to anyone: it has no admin password. Run this again with --new-password`)

    // names for the tunnels only once they work: the relay gives them out from the moment it is told to
    let is = null
    if (domain) {
      is = await names(domain, dir).catch((e) => { console.log(`(${e.message})`); return "not yet" })
      if (is === "ready" && await open(`https://${domain}`) !== false) { console.log(`(${domain} itself doesn't reach the relay)`); is = "not yet" }
      if (is === "ready" && (await wrangler(["deploy", "--keep-vars", "--var", `TUNNEL_HOST:${domain}`], dir, { quiet: true, env })).code !== 0) is = "not yet"
    }

    // (with a name for each tunnel, the relay's own address has none of them, and can have the page)
    const ready = is === "ready", page = ready ? `https://${domain}` : await adminPage(name, address, askedAdmin, dir, env), before = relay(name)
    keep(name, { page, ...(domain && { domain }), ...(before.link && domain && { link: `https://${domain}/${before.link.split("/").pop()}` }) })
    const link = await first(name)
    const tunnels = !domain ? "" : ready ? `\nTunnels are https://<token>.${domain}/\n`
      : `\nTunnels are https://${domain}/t/<token>/ for now. For https://<token>.${domain}/: ${is === "no record" ? `add the DNS record  A  *.${domain}  192.0.2.1  proxied  and` : "it doesn't answer yet because the certificate isn't ready. Wait a few minutes and"} run this again.\n`
    console.log(`\nYour relay is ${exists ? "up to date" : "up"}: ${domain ? `https://${domain}` : address}\n${tunnels}${link ? "\nOn this computer:\n\n  npx anontun 3000\n" : ""}
For another computer or person, create an access link:

  npx anontun links add <name>
${page ? `\nAdmin page: ${page} (npx anontun admin shows the password)\n` : ""}`)
    if (!link) console.log(relay(name).owner ? "The relay isn't reachable yet. The commands above will work in a few minutes." : `The admin password isn't saved on this computer, so you can't create access links from here. Run this again with --new-password to set a new one.`)
  } finally { clean() }
}
