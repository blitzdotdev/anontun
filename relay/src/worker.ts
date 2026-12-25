// anontun Worker — entry point.
//
// Routes:
//   GET  /                           → tiny landing page with usage instructions
//   GET  /_health                    → "ok"
//   WS   /_connect                   → connector opens this; relay assigns a token.
//                                      ?token=&secret= re-attaches after a drop
//   GET  /_connect/sse               → connector opens an SSE stream instead of a
//                                      WebSocket; relay assigns a token + secret.
//                                      ?token=&secret= re-attaches to a live tunnel
//   POST /_respond/<token>           → sse connector posts frames back
//                                      (x-anontun-secret header required)
//   *    /t/<token>/<rest>           → proxied to the DO holding that token
//   *    <token>.<TUNNEL_HOST>/<rest> → same, host-based (when TUNNEL_HOST is set)
//
// With OWNER_PASSWORD set, the first two and the connector's are under /<secret>/, a link
// the owner made, and a 404 anywhere else; and there is
//   /admin                           → the links and open tunnels, for the owner (admin.ts);
//                                      / goes there, on a relay with a domain. Without one
//                                      the page is at another address (AdminPage)
// Public tunnel URLs are built from the host alone, so they never show a link.
//
// Connector flow (ws):
//   1. CLI dials wss://anontun.example.com/_connect
//   2. Worker generates a fresh token, idFromName(token), forwards the upgrade
//      to a brand-new TunnelDO with that name.
//   3. DO's onConnect stores the WS, sends a "registered" frame back with the
//      public URL.
//
// Connector flow (sse):
//   1. CLI GETs https://anontun.example.com/_connect/sse
//   2. Worker generates a fresh token, forwards to the DO, which answers with a
//      text/event-stream carrying "registered" (token, url, secret) and then
//      every relay → connector frame as one `data:` event.
//   3. CLI answers with POST /_respond/<token>, one frame per call.
//   4. If the stream drops, CLI reconnects with ?token=&secret= within the
//      DO's grace window; queued frames are flushed on re-attach.
//
// Public flow:
//   1. Anyone hits /t/<token>/<anything>
//   2. Worker parses token, idFromName(token), forwards to that DO.
//   3. DO's onRequest proxies through the connector.

import { WorkerEntrypoint } from "cloudflare:workers"
import { admin, sha256 } from "./admin"
import { LinksDO } from "./links"
import { TunnelDO } from "./tunnel-do"
import { generateToken, canonicalToken } from "./tokens"
import type { Env } from "./types"

export { LinksDO, TunnelDO }

/** The admin page for a relay without a domain, at an address of its own: the Worker there (../admin) comes in here, and nothing else can. */
export class AdminPage extends WorkerEntrypoint<Env> {
  override fetch(req: Request): Response | Promise<Response> {
    if (!this.env.OWNER_PASSWORD) return jsonError("not_found", "no route", 404)
    const url = new URL(req.url)
    if (url.pathname !== "/" && !/^\/admin(\/|$)/.test(url.pathname)) return jsonError("not_found", "no route", 404)
    // <name>-admin.<account>.workers.dev is the page of <name>.<account>.workers.dev, where links have to go
    const relay = url.origin.replace(/^(https?:\/\/[^.]+)-admin(?=\.)/, "$1")
    return url.pathname === "/" ? Response.redirect(`${url.origin}/admin`, 302) : admin(req, this.env, this.env.OWNER_PASSWORD, true, relay)
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    let pathname = url.pathname
    const base = `${url.protocol}//${url.host}`
    const tunnelHost = (env.TUNNEL_HOST ?? "").toLowerCase().replace(/^\.+|\.+$/g, "")
    const publicUrl = (token: string) => tunnelHost ? `https://${token}.${tunnelHost}/` : `${base}/t/${token}/`

    // Host-based tunnels: <token>.<TUNNEL_HOST>/<path>. Rewritten to the path
    // form and handed to the same DO, so the DO never sees the difference.
    if (tunnelHost && url.hostname !== tunnelHost && url.hostname.endsWith(`.${tunnelHost}`)) {
      const label = url.hostname.slice(0, -(tunnelHost.length + 1))
      const token = canonicalToken(label)
      if (!token) return jsonError("not_found", "bad token format", 404)
      const id = env.TUNNEL.idFromName(token)
      const fwd = new Request(`${base}/t/${token}${pathname}${url.search}`, req)
      return env.TUNNEL.get(id).fetch(fwd)
    }

    let link = "" // the id of the link a tunnel is opened with
    if (env.OWNER_PASSWORD) {
      const own = !!tunnelHost && url.hostname === tunnelHost // tunnels have names of their own: this host has none
      if (own && pathname === "/") return Response.redirect(`${base}/admin`, 302)
      if (/^\/admin(\/|$)/.test(pathname)) return admin(req, env, env.OWNER_PASSWORD, own)
      if (own && pathname.startsWith("/t/")) {
        const [, , t, ...rest] = pathname.split("/"), token = canonicalToken(t ?? "")
        return token ? Response.redirect(`${publicUrl(token)}${rest.join("/")}${url.search}`, 307) : jsonError("not_found", "bad token format", 404)
      }
      if (!pathname.startsWith("/t/")) {
        const [, first = "", ...rest] = pathname.split("/")
        // (a connector's answers have the tunnel's own secret with them, and there is one for each request: no need to ask about the link)
        const answers = rest[0] === "_respond"
        if (!/^[0-9a-f]{48}$/.test(first)) return jsonError("not_found", "no route", 404)
        if (!answers) link = await env.LINKS.get(env.LINKS.idFromName("links")).use(await sha256(first)) ?? ""
        if (!answers && !link) return jsonError("not_found", "no route", 404)
        // From here on, and in the DO, the path is as on a relay that is open.
        pathname = url.pathname = `/${rest.join("/")}`
      }
    }

    if (pathname === "/" || pathname === "") {
      return new Response(LANDING, { headers: { "content-type": "text/html; charset=utf-8" } })
    }

    if (pathname === "/_health") {
      return new Response("ok", { headers: { "content-type": "text/plain" } })
    }

    if (pathname === "/_connect") {
      if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return jsonError("bad_request", "expected websocket upgrade (use /_connect/sse for the sse transport)", 400)
      }
      // ?token=&secret= re-attaches to a live tunnel after the socket dropped,
      // so the public URL survives; without them a fresh tunnel is created.
      const qToken = url.searchParams.get("token")
      const qSecret = url.searchParams.get("secret")
      let token: string
      let reconnect = false
      if (qToken) {
        const t = canonicalToken(qToken)
        if (!t || !qSecret) return jsonError("bad_request", "reconnect needs a valid token and secret", 400)
        token = t
        reconnect = true
      } else {
        token = generateToken()
      }
      const id = env.TUNNEL.idFromName(token)
      const fwd = new Request(url, req)
      fwd.headers.set("x-anontun-token", token)
      fwd.headers.set("x-anontun-base", base)
      fwd.headers.set("x-anontun-url", publicUrl(token))
      if (reconnect) fwd.headers.set("x-anontun-reconnect", "1")
      fwd.headers.set("x-anontun-link", link)
      return env.TUNNEL.get(id).fetch(fwd)
    }

    if (pathname === "/_connect/sse") {
      if (req.method !== "GET") return jsonError("method_not_allowed", "GET only", 405)
      const qToken = url.searchParams.get("token")
      const qSecret = url.searchParams.get("secret")
      let token: string
      let reconnect = false
      if (qToken) {
        const t = canonicalToken(qToken)
        if (!t || !qSecret) return jsonError("bad_request", "reconnect needs a valid token and secret", 400)
        token = t
        reconnect = true
      } else {
        token = generateToken()
      }
      const id = env.TUNNEL.idFromName(token)
      const fwd = new Request(url, { method: "GET", headers: req.headers, signal: req.signal })
      fwd.headers.set("x-anontun-token", token)
      fwd.headers.set("x-anontun-base", base)
      fwd.headers.set("x-anontun-url", publicUrl(token))
      if (reconnect) fwd.headers.set("x-anontun-reconnect", "1")
      fwd.headers.set("x-anontun-link", link)
      return env.TUNNEL.get(id).fetch(fwd)
    }

    const r = pathname.match(/^\/_respond\/([^/]+)\/?$/)
    if (r) {
      if (req.method !== "POST") return jsonError("method_not_allowed", "POST only", 405)
      const token = canonicalToken(r[1]!)
      if (!token) return jsonError("not_found", "bad token format", 404)
      const id = env.TUNNEL.idFromName(token)
      return env.TUNNEL.get(id).fetch(new Request(url, req))
    }

    const m = pathname.match(/^\/t\/([^/]+)(?:\/|$)/)
    if (m) {
      const token = canonicalToken(m[1]!)
      if (!token) return jsonError("not_found", "bad token format", 404)
      const id = env.TUNNEL.idFromName(token)
      if (token !== m[1]) {
        // Uppercase/mixed-case token in the path: canonicalise so the DO's
        // prefix stripping and the connector's --keep-path prefix agree.
        const fwd = new Request(`${base}/t/${token}${pathname.slice(m[0].length - (m[0].endsWith("/") ? 1 : 0))}${url.search}`, req)
        return env.TUNNEL.get(id).fetch(fwd)
      }
      return env.TUNNEL.get(id).fetch(req)
    }

    return jsonError("not_found", "no route", 404)
  },
} satisfies ExportedHandler<Env>

// (any page may read these: the website's deploy page asks a new relay whether it answers yet)
function jsonError(code: string, message: string, status: number): Response {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" },
  })
}

const LANDING = `<!DOCTYPE html><html><head>
<meta charset="utf-8"><title>anontun</title>
<style>body{font:14px ui-monospace,monospace;max-width:60ch;margin:40px auto;padding:0 20px;background:#0f0f12;color:#e8e8ec}h1{font-size:18px}code{background:#1a1a1f;padding:2px 4px;border-radius:3px}pre{background:#1a1a1f;padding:12px;border-radius:6px;overflow:auto}a{color:#f06}</style>
</head><body>
<h1>anontun</h1>
<p>A relay for tunnels to localhost, HTTP and WebSockets.</p>
<p>Expose a local port to a public URL:</p>
<pre>npx anontun 3000</pre>
<p>The CLI prints a URL like <code>https://anontun.example.com/t/&lt;token&gt;/</code>. Anything you hit on that URL is proxied to <code>http://localhost:3000</code> on the machine running the CLI. WebSockets supported. Tunnel dies when the CLI exits.</p>
<p>Behind an HTTPS-only proxy that blocks WebSocket upgrades (CI, agent sandboxes)? The CLI falls back to <code>--transport sse</code> automatically.</p>
<p>Source: <a href="https://github.com/blitzdotdev/anontun">github</a></p>
</body></html>`
