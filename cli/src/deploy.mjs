// anontun deploy: your own relay, on your Cloudflare account, in one command. The relay comes built with this package
// (../relay); wrangler, Cloudflare's own tool, signs in and uploads it. Again: brings it up to this version, the link stays.
//
// The link has a secret in it, and only who has it can open tunnels. It is kept in ~/.config/anontun/relay.json, readable
// by you only, so `anontun <port>` needs nothing else on this computer.
import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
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
function keep(name, link) {
  const s = saved()
  mkdirSync(dirname(FILE), { recursive: true })
  writeFileSync(FILE, JSON.stringify({ last: name, links: { ...s.links, [name]: link } }, null, 2) + "\n", { mode: 0o600 })
  chmodSync(FILE, 0o600)
}

/**
 * Runs wrangler. quiet: what it says is for us ({code, out}); else it has this terminal to itself, to ask what it needs
 * to (signing in, a name for the account's workers.dev).
 */
function wrangler(args, cwd, { quiet = false, env = {} } = {}) {
  const own = process.env.ANONTUN_WRANGLER // tests: a wrangler that is here already
  const [cmd, first] = own ? [process.execPath, [own]] : [process.platform === "win32" ? "npx.cmd" : "npx", ["--yes", "wrangler@4"]]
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

/** Whether a relay answers without its secret. (A new one may not answer at all yet, which is no answer either.) */
async function open(address) {
  for (let n = 0; n < 3; n++) {
    const r = await fetch(`${address}/_health`, { signal: AbortSignal.timeout(5000) }).then(async (r) => ({ status: r.status, text: await r.text() }), () => null)
    if (r?.status === 200 && r.text === "ok") return true
    if (r?.status === 404 && r.text.includes("no route")) return false
    await new Promise((r) => setTimeout(r, 1000))
  }
  return false
}

export async function deploy(args) {
  let name = "anontun", newLink = false
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--name") name = args[++i] ?? ""
    else if (args[i] === "--new-link") newLink = true
    else throw new Error(`deploy has no ${args[i]} (--name <name>, --new-link)`)
  }
  if (!/^[a-z0-9]([a-z0-9-]{0,52}[a-z0-9])?$/.test(name)) throw new Error("a name is a to z, digits and -")
  const [major, minor] = process.versions.node.split(".").map(Number)
  if (major < 22 || (major === 22 && minor < 19)) throw new Error(`deploying needs Node 22.19 or newer (Cloudflare's wrangler does); this is ${process.versions.node}. Tunnels themselves run on 18`)
  if (!existsSync(join(RELAY, "worker.js"))) throw new Error("the relay isn't built here: npm run build, in the repo")

  const dir = mkdtempSync(join(tmpdir(), "anontun-"))
  try {
    writeFileSync(join(dir, "worker.js"), readFileSync(join(RELAY, "worker.js")))
    writeFileSync(join(dir, "wrangler.toml"), readFileSync(join(RELAY, "wrangler.toml"), "utf8")
      .replace(/^name = .*/m, `name = "${name}"`).replace(/^main = .*/m, 'main = "worker.js"\nworkers_dev = true'))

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

    // the one thing that must not be: a relay anyone can open tunnels on
    if (await open(address)) throw new Error(`the relay at ${address} is open to anyone: it has no secret. Run this again with --new-link`)

    if (!secret) {
      const link = saved().links?.[name]
      console.log(`\nYour relay is up to date: ${address}\nIts link is the one it had${link?.startsWith(address + "/") ? "" : " (not known on this computer; --new-link makes a new one)"}.\n`)
      return
    }
    const link = `${address}/${secret}`
    keep(name, link)
    console.log(`\nYour relay is up. On this computer:\n\n  npx anontun 3000\n\n${process.stdout.isTTY
      ? `Anywhere else (another computer, your agents' environment), set this first:\n\n  ANONTUN_RELAY=${link}\n\nWho has that link can open tunnels on your account: keep it like a password.`
      : `Anywhere else, set ANONTUN_RELAY to its link. It is a secret, so it isn't printed here: it is in ${FILE}`}\n`)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
