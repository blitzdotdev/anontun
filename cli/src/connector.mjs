// anontun connector. Attaches to the relay over one of two transports and
// handles incoming framed HTTP/WS requests by forwarding to the local origin.
//
//   ws   — one WebSocket to /_connect (frames both ways)
//   sse  — GET /_connect/sse streams relay → connector frames as Server-Sent
//          Events; connector → relay frames go as POST /_respond/<token>.
//          Plain HTTPS only, so it works behind proxies that refuse WebSocket
//          upgrades (CI runners, agent sandboxes). Reconnects with the token
//          and secret if the stream drops.
//
// `transport: "auto"` tries ws first and falls back to sse if the upgrade is
// refused before the relay registers the tunnel.

import { WebSocket } from "ws"
import http from "node:http"
import https from "node:https"
import { URL } from "node:url"
import dns from "node:dns"
import { ConnectProxyAgent, proxyUrlFor } from "./proxy-agent.mjs"

// Node asks getaddrinfo for the origin with AI_ADDRCONFIG, which drops IPv6
// results on a host that has no global IPv6 address — a container, typically.
// A dev server bound to IPv6 loopback (Vite's default `localhost` resolves to
// ::1) is then unreachable: the connector dials 127.0.0.1 and the tunnel
// answers 502 origin_unreachable, while curl on the same box works. Look the
// origin up without that hint; Node still tries every address it gets back, so
// an IPv4-only origin keeps working too.
const originLookup = (hostname, options, cb) => dns.lookup(hostname, { ...options, hints: 0 }, cb)

const SSE_RECONNECT_ATTEMPTS = 10
const SSE_RECONNECT_DELAY_MS = 1000
const WS_RECONNECT_ATTEMPTS = 10
const WS_RECONNECT_DELAY_MS = 1000

// Clean shutdown: tell the relay we are leaving so the public URL turns into
// a 503 right away instead of after a stream timeout + reconnect grace.
let onShutdown = null
let shuttingDown = false
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, async () => {
    if (shuttingDown) process.exit(0)
    shuttingDown = true
    try { await Promise.race([onShutdown?.(), sleep(2000)]) } catch {}
    process.exit(0)
  })
}

function ended(why) {
  console.error(`anontun: the tunnel is closed: ${why || "the relay's admin closed it"}`)
  process.exit(1)
}

// keepPath: forward the public path with its /t/<token> prefix intact instead
// of stripped. Needed for apps that must be served under that prefix — e.g. a
// Vite dev server started with base=/t/<token>/ — otherwise the origin sees
// "/" and redirects to its base, which loops back through the relay.
export async function startConnector({ relayBase, originUrl, transport = "auto", keepPath = false }) {
  relayBase = relayBase.replace(/\/+$/, "")

  if (transport === "ws" || transport === "auto") {
    try {
      await runWsTransport({ relayBase, originUrl, keepPath })
      return
    } catch (e) {
      if (transport === "ws") throw e
      console.error(`anontun: websocket transport failed (${e?.message ?? e}); falling back to sse`)
    }
  }
  await runSseTransport({ relayBase, originUrl, keepPath })
}

// ── ws transport ───────────────────────────────────────────────

// Heartbeat so idle-connection reapers (proxies, the Cloudflare edge) do not
// cut a tunnel that is simply quiet. The relay answers `ping` with `pong`.
const WS_HEARTBEAT_MS = 20_000

function runWsTransport({ relayBase, originUrl, keepPath }) {
  const wsBase = relayBase.replace(/^http/, "ws")

  // The `ws` package ignores HTTPS_PROXY; tunnel the relay socket through
  // the proxy with a CONNECT agent when one is configured.
  const wsOpts = {}
  const proxyUrl = wsBase.startsWith("wss:") ? proxyUrlFor(relayBase) : null
  if (proxyUrl) {
    wsOpts.agent = new ConnectProxyAgent(proxyUrl)
    if (process.env.ANONTUN_DEBUG) console.error(`[anontun] relay via proxy ${new URL(proxyUrl).host}`)
  }

  let token = null
  let secret = null
  let announced = false   // the first URL has been printed
  let publicUrl = null    // the URL last printed
  let socket = null

  const origin = createOriginBridge(originUrl, keepPath, (frame) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return
    try { socket.send(JSON.stringify(frame)) } catch {}
  })

  // Send `bye` before closing: a bare close looks like a dropped socket, which
  // the relay holds open for the re-attach grace instead of tearing down.
  onShutdown = () => new Promise((r) => {
    const ws = socket
    if (!ws || ws.readyState !== WebSocket.OPEN) { r(); return }
    ws.once("close", r)
    try { ws.send(JSON.stringify({ type: "bye" })) } catch {}
    try { ws.close(1000, "bye") } catch { r() }
  })

  return new Promise((resolve, reject) => {
    let attempt = 0

    const connect = () => {
      // With a token + secret the relay re-attaches us to the same tunnel, so
      // the public URL survives a dropped socket.
      const url = token && secret
        ? `${wsBase}/_connect?token=${encodeURIComponent(token)}&secret=${encodeURIComponent(secret)}`
        : `${wsBase}/_connect`
      const ws = new WebSocket(url, wsOpts)
      socket = ws
      let heartbeat = null

      const stopHeartbeat = () => { if (heartbeat) { clearInterval(heartbeat); heartbeat = null } }

      ws.on("open", () => {
        heartbeat = setInterval(() => {
          if (ws.readyState !== WebSocket.OPEN) return
          try { ws.ping() } catch {}
          try { ws.send(JSON.stringify({ type: "ping", id: "hb" })) } catch {}
        }, WS_HEARTBEAT_MS)
        if (heartbeat.unref) heartbeat.unref()
      })

      ws.on("message", (raw) => {
        let msg
        try { msg = JSON.parse(raw.toString()) } catch { return }
        if (msg.type === "registered") {
          attempt = 0
          token = msg.token
          secret = msg.secret ?? secret
          origin.setToken(msg.token)
          if (!announced) {
            announced = true
            publicUrl = msg.url
            printRegistered(msg.url, originUrl, "ws")
            resolve()
          } else if (msg.url !== publicUrl) {
            // The relay could not re-attach (grace expired, or it predates ws
            // re-attach and ignored ?token=) and issued a fresh tunnel. The old
            // link is dead; print the new one instead of leaving the user with
            // a URL that 503s.
            console.error("anontun: the relay issued a new tunnel instead of re-attaching; the previous URL is gone")
            publicUrl = msg.url
            printRegistered(msg.url, originUrl, "ws")
          }
          return
        }
        origin.handleFrame(msg)
      })

      const retry = (why) => {
        stopHeartbeat()
        if (shuttingDown || socket !== ws) return
        socket = null
        if (!announced) { reject(new Error(why)); return }
        if (attempt >= WS_RECONNECT_ATTEMPTS) {
          console.error(`anontun: ${why}; giving up after ${attempt} attempts`)
          process.exit(1)
        }
        attempt++
        console.error(`anontun: ${why}; reconnecting (${attempt}/${WS_RECONNECT_ATTEMPTS})`)
        setTimeout(connect, WS_RECONNECT_DELAY_MS * Math.min(attempt, 5))
      }

      ws.on("close", (code, reason) => {
        // The relay refuses a re-attach it cannot match (gone, or taken over).
        // Fall back to a fresh tunnel: the URL changes, which is better than
        // exiting, and the new URL is printed on `registered`.
        if (code === 4403 || code === 4409) { token = null; secret = null }
        // The relay's owner ended it: coming back would only be ended again.
        if (code === 4410) ended(reason?.toString())
        retry(`relay socket closed (code=${code}${reason?.length ? ` ${reason.toString()}` : ""})`)
      })
      ws.on("error", (err) => retry(`relay socket error: ${err.message}`))
    }

    connect()
  })
}

// ── sse transport ──────────────────────────────────────────────

async function runSseTransport({ relayBase, originUrl, keepPath }) {
  let token = null
  let secret = null
  let announced = false

  // Frames that belong to one WS stream must arrive in order, so POSTs are
  // chained per id. HTTP responses (one per id) go out in parallel.
  const chains = new Map()
  const post = async (frame) => {
    const res = await fetch(`${relayBase}/_respond/${token}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-anontun-secret": secret },
      body: JSON.stringify(frame),
    })
    if (res.status === 403 || res.status === 404) {
      throw new Error(`relay rejected frame (${res.status}); tunnel is gone`)
    }
    if (!res.ok) console.error(`anontun: /_respond returned ${res.status}`)
  }
  const send = (frame) => {
    if (!token || !secret) return
    const prev = chains.get(frame.id) ?? Promise.resolve()
    const next = prev.then(() => post(frame)).catch((e) => {
      console.error(`anontun: ${e.message}`)
      if (/tunnel is gone/.test(e.message)) process.exit(1)
    })
    chains.set(frame.id, next)
    next.then(() => { if (chains.get(frame.id) === next) chains.delete(frame.id) })
  }

  const origin = createOriginBridge(originUrl, keepPath, send)
  onShutdown = () => (token && secret) ? post({ type: "bye" }) : Promise.resolve()

  for (let attempt = 0; ; attempt++) {
    const url = token
      ? `${relayBase}/_connect/sse?token=${encodeURIComponent(token)}&secret=${encodeURIComponent(secret)}`
      : `${relayBase}/_connect/sse`
    let res
    try {
      res = await fetch(url, { headers: { accept: "text/event-stream" } })
    } catch (e) {
      if (attempt >= SSE_RECONNECT_ATTEMPTS) throw new Error(`sse connect failed: ${e.message}`)
      await sleep(SSE_RECONNECT_DELAY_MS)
      continue
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "")
      // 403/409 mean the tunnel is gone or taken; a fresh token will not help either.
      throw Object.assign(new Error(`relay answered ${res.status} on /_connect/sse: ${text.slice(0, 200)}`), { status: res.status })
    }
    if (!/text\/event-stream/.test(res.headers.get("content-type") ?? "")) {
      throw new Error(`relay did not open an event stream (content-type ${res.headers.get("content-type")})`)
    }

    attempt = 0
    let dropReason = "stream ended"
    try {
      await readSse(res.body, (msg) => {
        if (msg.type === "registered") {
          token = msg.token
          secret = msg.secret
          origin.setToken(token)
          if (!announced) { announced = true; printRegistered(msg.url, originUrl, "sse") }
          return
        }
        if (msg.type === "closed") ended(msg.reason)
        origin.handleFrame(msg)
      })
    } catch (e) {
      // An abrupt socket close surfaces as a read error ("terminated",
      // ECONNRESET), not as a clean end of stream. Treat both as a drop.
      dropReason = e?.message ?? String(e)
      if (!token) throw new Error(`sse stream failed before the relay registered the tunnel: ${dropReason}`)
    }

    if (!token) throw new Error("sse stream ended before the relay registered the tunnel")
    console.error(`anontun: sse stream dropped (${dropReason}); reconnecting`)
    await sleep(SSE_RECONNECT_DELAY_MS)
  }
}

// Parse a text/event-stream body; calls onEvent with each JSON `data:` payload.
async function readSse(body, onEvent) {
  const reader = body.getReader()
  const dec = new TextDecoder()
  let buf = ""
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let idx
    while ((idx = buf.indexOf("\n\n")) !== -1) {
      const block = buf.slice(0, idx)
      buf = buf.slice(idx + 2)
      const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n")
      if (!data) continue  // comment / keepalive
      let msg
      try { msg = JSON.parse(data) } catch { continue }
      if (process.env.ANONTUN_DEBUG) console.error(`[anontun] recv: ${msg.type} id=${msg.id ?? ""} ${msg.upgrade ? "(upgrade)" : ""}`)
      onEvent(msg)
    }
  }
}

// ── origin bridge (shared by both transports) ──────────────────
//
// Turns relay frames into requests against the local origin and hands the
// answers to `sendFrame`.

function createOriginBridge(originUrl, keepPath, sendFrame) {
  const upstreamWss = new Map()  // id → upstream WS connections to local origin
  let tunnelToken = ""           // set on register; used by prefixFor()

  function setToken(token) {
    tunnelToken = token
  }

  // The origin's address with the request's path and query. The path comes from
  // whoever holds the public URL, so it must never pick the host:
  // `new URL("//192.168.1.1/admin", origin)` resolves to 192.168.1.1 (and "/\\host"
  // does the same), which would let anyone with the link reach any machine this
  // one can reach. Parsing it under a fixed dummy host keeps "//x" as a path.
  const origin = new URL(originUrl)
  function originTarget(path) {
    const p = new URL(`http://origin${path.startsWith("/") ? "" : "/"}${path}`)
    return { protocol: origin.protocol, hostname: origin.hostname, port: origin.port, host: origin.host, pathname: p.pathname, search: p.search }
  }

  // keepPath re-adds the "/t/<token>" prefix the relay strips off a path-based
  // request. Host-based requests (<token>.tunnel.../) never carried that prefix,
  // and the relay serves both forms for the same tunnel — so this has to be decided
  // per request, from the public Host header, not once at registration. Adding the
  // prefix to a host-based request makes the origin 404 every path.
  function prefixFor(headers) {
    if (!keepPath || !tunnelToken) return ""
    const host = (headers?.host ?? "").toLowerCase()
    return host.startsWith(`${tunnelToken.toLowerCase()}.`) ? "" : `/t/${tunnelToken}`
  }

  function handleFrame(msg) {
    if (process.env.ANONTUN_DEBUG) console.error(`[anontun] frame: ${msg.type} id=${msg.id ?? ""} ${msg.upgrade ? "(upgrade)" : ""}`)
    switch (msg.type) {
      case "req_open":
        if (msg.upgrade) handleUpgrade(msg)
        else handleHttp(msg)
        return
      case "ws_frame":
        forwardWsFrame(msg)
        return
      case "ws_close":
        closeUpstreamWs(msg.id, msg.code, msg.reason)
        return
      case "ping":
        sendFrame({ type: "pong", id: msg.id })
        return
    }
  }

  // ── HTTP request handler ─────────────────────────────────────

  function handleHttp(msg) {
    const target = originTarget(prefixFor(msg.headers) + msg.path)
    const lib = target.protocol === "https:" ? https : http
    const headers = { ...msg.headers }
    // Don't forward our own host header — set the local origin's host.
    delete headers.host
    delete headers["content-length"]  // node will recompute
    // Force the local origin to return UNcompressed bytes. CF Workers'
    // Response constructor strips content-encoding from raw byte responses,
    // so if upstream sends gzip, the relay would forward compressed bytes
    // without the encoding header — clients then can't decode. Asking for
    // identity makes the body plain; CF re-encodes on the way out and sets
    // Content-Encoding correctly.
    headers["accept-encoding"] = "identity"

    const body = msg.body_b64 ? Buffer.from(msg.body_b64, "base64") : Buffer.alloc(0)

    const reqOpts = {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      method: msg.method,
      path: target.pathname + target.search,
      headers,
      lookup: originLookup,
    }
    const req = lib.request(reqOpts, (res) => {
      const chunks = []
      res.on("data", (c) => chunks.push(c))
      res.on("end", () => {
        const respBody = Buffer.concat(chunks)
        sendFrame({
          type: "res_open",
          id: msg.id,
          status: res.statusCode ?? 502,
          headers: responseHeaders(res.headers),
          body_b64: respBody.toString("base64"),
        })
      })
    })
    req.on("error", (err) => {
      sendFrame({
        type: "res_open",
        id: msg.id,
        status: 502,
        headers: { "content-type": "application/json" },
        body_b64: Buffer.from(JSON.stringify({ error: { code: "origin_unreachable", message: err.message } })).toString("base64"),
      })
    })
    if (body.length > 0) req.write(body)
    req.end()
  }

  // ── WebSocket upgrade handler ─────────────────────────────────

  function handleUpgrade(msg) {
    const wsScheme = originUrl.startsWith("https:") ? "wss:" : "ws:"
    const target = originTarget(prefixFor(msg.headers) + msg.path)
    const targetUrl = `${wsScheme}//${target.host}${target.pathname}${target.search}`

    // Forward the requested subprotocols (e.g. Vite's HMR client sends
    // `vite-hmr`; the dev server ignores upgrades without it). The `ws`
    // client emits the header itself, so it is stripped from the passthrough
    // set and re-supplied here as the protocols argument.
    const protocols = (msg.headers?.["sec-websocket-protocol"] ?? "")
      .split(",").map((p) => p.trim()).filter(Boolean)
    const upstream = new WebSocket(targetUrl, protocols, {
      headers: stripHopByHop(msg.headers),
      lookup: originLookup,
    })
    upstream.binaryType = "arraybuffer"

    // Capture the 101's response headers when they arrive...
    let respHeaders = {}
    upstream.on("upgrade", (res) => {
      for (const [k, v] of Object.entries(res.headers)) {
        respHeaders[k] = Array.isArray(v) ? v.join(", ") : String(v ?? "")
      }
    })
    // ...but DEFER sending res_open (and thus the public client's 101)
    // until the upstream is fully OPEN. Otherwise the public client sees
    // 101 and starts sending frames immediately, and forwardWsFrame()
    // drops them because upstream.readyState is still CONNECTING.
    upstream.on("open", () => {
      sendFrame({
        type: "res_open",
        id: msg.id,
        status: 101,
        headers: respHeaders,
      })
      upstreamWss.set(msg.id, upstream)
    })
    upstream.on("message", (data, isBinary) => {
      let bytes
      if (typeof data === "string") bytes = Buffer.from(data)
      else if (data instanceof ArrayBuffer) bytes = Buffer.from(data)
      else bytes = data
      sendFrame({
        type: "ws_frame",
        id: msg.id,
        data_b64: bytes.toString("base64"),
        binary: !!isBinary,
      })
    })
    upstream.on("close", (code, reason) => {
      upstreamWss.delete(msg.id)
      sendFrame({ type: "ws_close", id: msg.id, code, reason: reason?.toString() })
    })
    upstream.on("error", (err) => {
      // Best-effort: report failure as a non-101 res_open if no upgrade ever fired
      if (upstream.readyState !== WebSocket.OPEN) {
        sendFrame({
          type: "res_open",
          id: msg.id,
          status: 502,
          headers: { "content-type": "application/json" },
          body_b64: Buffer.from(JSON.stringify({ error: { code: "ws_origin_error", message: err.message } })).toString("base64"),
        })
      }
    })
  }

  function forwardWsFrame(msg) {
    const upstream = upstreamWss.get(msg.id)
    if (process.env.ANONTUN_DEBUG) console.error(`[anontun] forwardWsFrame id=${msg.id} upstream=${upstream ? "yes" : "no"} readyState=${upstream?.readyState}`)
    if (!upstream || upstream.readyState !== WebSocket.OPEN) return
    const data = Buffer.from(msg.data_b64, "base64")
    if (msg.binary) upstream.send(data, { binary: true })
    else upstream.send(data.toString("utf8"), { binary: false })
  }

  function closeUpstreamWs(id, code, reason) {
    const upstream = upstreamWss.get(id)
    if (!upstream) return
    try { upstream.close(code ?? 1000, reason ?? "") } catch {}
    upstreamWss.delete(id)
  }

  return { handleFrame, setToken }
}

function printRegistered(url, originUrl, transport) {
  console.log(`\n  ${url}\n`)
  console.log(`  → ${originUrl}  (${transport})\n`)
  console.log(`  (Ctrl-C to stop)\n`)
}

// Node gives a repeated header as an array. Set-Cookie must stay one header per
// cookie: joined with ", " a browser reads only the first one. Other repeated
// headers are joined, as HTTP allows.
function responseHeaders(headers) {
  const out = {}
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === "set-cookie") out[k] = [].concat(v).map(String)
    else out[k] = Array.isArray(v) ? v.join(", ") : String(v ?? "")
  }
  return out
}

function stripHopByHop(headers) {
  const out = {}
  const skip = new Set(["host", "connection", "upgrade", "sec-websocket-key", "sec-websocket-version", "sec-websocket-extensions", "sec-websocket-protocol"])
  for (const [k, v] of Object.entries(headers || {})) {
    if (skip.has(k.toLowerCase())) continue
    out[k] = v
  }
  return out
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}
