// /admin — the owner's part of a relay: its links and open tunnels. The CLI asks with the owner's password (Bearer);
// the page signs in with it once and has a cookie from then on.
//
// The page is only on a host that serves no tunnels (see worker.ts). What comes through a tunnel is someone else's page:
// at the same address it could do here whatever the signed-in owner can.

import { INTER, PAGE } from "./page"
import { timingSafeEqual } from "./tunnel-do"
import type { Env } from "./types"

const COOKIE = "__Host-anontun", DAYS = 30
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map((x) => x.toString(16).padStart(2, "0")).join("")
export const sha256 = async (s: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))
/** Two strings compared by their hashes, so neither how long nor how alike they are shows. */
const same = async (a: string, b: string) => timingSafeEqual(await sha256(a), await sha256(b))

async function sign(until: number, password: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  return `${until}.${hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`anontun admin ${until}`)))}`
}
/** Whether the request has a cookie signed with the password: a new password ends every sign-in. */
async function signedIn(req: Request, password: string): Promise<boolean> {
  const c = (req.headers.get("cookie") ?? "").split(/;\s*/).find((x) => x.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? "", until = Number(c.split(".")[0])
  return until > Date.now() && timingSafeEqual(c, await sign(until, password))
}
const json = (x: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(x), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } })
const no = (code: string, message: string, status: number) => json({ error: { code, message } }, status)

export async function admin(req: Request, env: Env, password: string, hasPage: boolean, relay = new URL(req.url).origin): Promise<Response> {
  const url = new URL(req.url), path = url.pathname.replace(/\/$/, ""), links = env.LINKS.get(env.LINKS.idFromName("links"))
  if (path === "/admin" && hasPage && req.method === "GET") {
    const nonce = hex(crypto.getRandomValues(new Uint8Array(16)))
    return new Response(PAGE.replaceAll("{{nonce}}", nonce).replace("{{relay}}", relay), { headers: {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "cross-origin-opener-policy": "same-origin",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    } })
  }
  if (path === "/admin/inter.woff2" && hasPage && req.method === "GET") return new Response(Uint8Array.from(atob(INTER), (c) => c.charCodeAt(0)), { headers: { "content-type": "font/woff2", "cache-control": "public, max-age=31536000, immutable" } })
  if (!path.startsWith("/admin/api")) return no("not_found", "no route", 404)

  const bearer = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1]
  if (!bearer) {
    // a tunnel's page is at a name beside this one, and its requests bring the cookie along: only this page's own may change anything
    if (!hasPage) return no("not_found", "no route", 404)
    if (req.method !== "GET" && req.headers.get("origin") !== url.origin) return no("forbidden", "not from this page", 403)
    if (path === "/admin/api/session" && req.method === "POST") {
      const { password: given } = await body(req)
      if (typeof given !== "string" || !await same(given.trim(), password)) return no("unauthorized", "Incorrect password", 401)
      return json({}, 200, { "set-cookie": `${COOKIE}=${await sign(Date.now() + DAYS * 86400_000, password)}; Path=/; Max-Age=${DAYS * 86400}; HttpOnly; Secure; SameSite=Strict` })
    }
    if (path === "/admin/api/session" && req.method === "DELETE") return json({}, 200, { "set-cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict` })
    if (!await signedIn(req, password)) return no("unauthorized", "not signed in", 401)
  } else if (!await same(bearer, password)) return no("unauthorized", "Incorrect password", 401)

  if (path === "/admin/api" && req.method === "GET") return json(await links.list())
  if (path === "/admin/api/links" && req.method === "POST") {
    const { name: n } = await body(req), name = typeof n === "string" ? n.trim().replace(/\s+/g, " ") : ""
    if (!name || name.length > 60) return no("bad_request", "Enter a name of up to 60 characters", 400)
    const secret = hex(crypto.getRandomValues(new Uint8Array(24))), link = await links.add(name, await sha256(secret))
    return link ? json({ ...link, secret }) : no("conflict", `A link named "${name}" already exists`, 409)
  }
  const [, what, id] = /^\/admin\/api\/(links|tunnels)\/([\w-]+)$/.exec(path) ?? []
  if (what && req.method === "DELETE") {
    if (what === "tunnels") { await links.end(id!); return json({}) }
    return await links.remove(id!) ? json({}) : no("not_found", "no such link", 404)
  }
  return no("not_found", "no route", 404)
}
const body = async (req: Request): Promise<Record<string, unknown>> => { try { return Object(await req.json()) } catch { return {} } }
