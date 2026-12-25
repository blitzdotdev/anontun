# anontun

A no-login, no-token tunnel service you self-host on Cloudflare. Once deployed, **any** client (you, your agents, anyone you give the URL to) can expose a local port without signing up for anything.

Website: [anontun.aisocket.dev](https://anontun.aisocket.dev) (source in `site/`). There is no shared public relay: you deploy your own.

```
[your laptop / agent]              [your CF Worker]              [public]
                                                                  
  npx anontun 3000  ──WS──▶  https://my-anontun.workers.dev/_connect
                                                                  
                             registered: token=abc123def456       ←  any HTTP/WS
                             URL: …/t/abc123def456/                  to that URL
```

## Why

Cloudflare's free quick-tunnels (`*.trycloudflare.com`) are flaky for WebSocket and have aggressive limits. Named tunnels work but require `cloudflared login` + a CF account on every machine that wants to expose a service.

`anontun` flips this: **you** host the tunnel relay (`npx anontun deploy`, once, on your own Cloudflare account). After that, anyone you give its link to — including AI agents you spawn — runs `npx anontun <port>` and gets a working public URL, with no account and no sign-in.

## Deploy the relay

Once, on your own Cloudflare account (a free one will do; needs Node 22.19 or newer):

```bash
npx anontun deploy
```

It signs you in, puts the relay on your account, and creates your admin password, which is saved on this computer
(`~/.config/anontun/relays.json`). `npx anontun 3000` now works here.

Without a terminal: `/deploy/` on the website does the same from a browser, signed in to your Cloudflare account.

- `npx anontun@latest deploy` again brings the relay up to the latest version; the password and the links stay.
- `--name <name>` for a second relay. Several Cloudflare accounts: it asks which (or set `CLOUDFLARE_ACCOUNT_ID`).

From this repo instead: `npm install && npm run build && node cli/src/cli.mjs deploy`. A relay without an admin password, open to anyone who has its
address, is `npx wrangler deploy` in `relay/` (the password is the Worker's `OWNER_PASSWORD`).

### Access links

Only people with an access link can open tunnels. Create one per person or device, so you can revoke them separately:

```bash
npx anontun links add cloud sessions       # prints ANONTUN_RELAY=https://.../<secret>, once: set it there
npx anontun links                          # list access links and active tunnels
npx anontun links revoke cloud sessions    # revoke it and close its tunnels
```

**An access link is a secret**: treat it like a password and keep it out of repos. Tunnel URLs never show it, and without one everything but the tunnels
themselves is a 404. The tunnels are public: anyone with a tunnel's URL reaches the port behind it.

There is also an admin page for this: `npx anontun admin` shows its address and password. On your own domain it is at the
relay's address. On workers.dev, tunnels share the relay's address, and a page opened through one could act as you, so the admin page gets its own:
a second, tiny Worker called `anontun-admin`.

The list is in the relay: in the SQLite storage of a Durable Object, on your account. Of a link it has the name, a hash, and when it was made and used.
The admin password can't open tunnels, and an access link can't manage anything. If the password leaks, run `npx anontun deploy --new-password`: it signs everyone out, and access links keep working.

### On a domain of your own

```bash
npx anontun deploy --domain tunnel.example.com
```

The domain (`example.com`) has to be on the same Cloudflare account. Links are then `https://tunnel.example.com/<secret>`, and each tunnel gets
a name of its own, `https://<token>.tunnel.example.com/`, with the path untouched, which is what most web apps need.

wrangler adds the name, its certificate and the route. It may not write DNS records, so for the names of tunnels one more is needed, `A *.tunnel.example.com
192.0.2.1`, proxied (the address is never reached). In a terminal the command offers to add it, with Cloudflare's `cf` tool, which asks you to sign in once
more; else it says so, and you add it and run the command again. Names are given out only once one of them answers, certificate and all:
until then tunnels are `https://tunnel.example.com/t/<token>/`. Cloudflare promises a certificate for `tunnel.example.com` only; the ones
we have seen covered `*.tunnel.example.com` too. If yours doesn't, tunnels keep the longer address.

`anontun deploy` remembers the domain. The workers.dev address goes on working. A site that is already at that name is not taken over: in a terminal
you are asked, in a script it is refused.

## Test

```bash
npm install
npm test                                   # boots wrangler dev + an origin + the CLI, ~90 s
RELAY=https://your-relay npm test          # same suite against a deployed relay (with an access link, if it has an admin password)
```

## Use the CLI

The CLI takes the access link from `--relay`, else `ANONTUN_RELAY`. On the computer the relay was deployed from it creates its own.

```bash
npx anontun 3000
#   https://anontun.YOURNAME.workers.dev/t/Q7R5X2KMABCD/
#
#   → http://localhost:3000
#
#   (Ctrl-C to stop)
```

That URL is now reachable by anyone, anywhere. Send it to an AI chat, a webhook tester, a teammate, whatever. Disconnects when you Ctrl-C.

## What works

- All HTTP methods, request + response headers passed through (each cookie as its own `Set-Cookie`)
- Request/response bodies up to 10 MB (v0 cap)
- WebSocket upgrades end-to-end (the bit that breaks on `*.trycloudflare.com`), including the
  requested subprotocol (`Sec-WebSocket-Protocol`, e.g. Vite's `vite-hmr`)
- One tunnel = one CLI process = one localhost service. New CLI = new token.
- Works behind proxies that refuse WebSocket upgrades: the CLI falls back to
  plain HTTPS (SSE + POST) by itself (see below)
- Host-based URLs (`https://<token>.tunnel.example.com/`) when the relay is
  has a domain and `TUNNEL_HOST` (see "On a domain of your own"); path-based
  `/t/<token>/` always works

## Behind a proxy (CI runners, Claude Code cloud, corporate laptops)

Sandboxes usually route every connection through an intercepting HTTPS proxy
on port 443. What passes differs per sandbox: plain requests, chunked
responses and Server-Sent Events always do; WebSocket upgrades pass in some
(Claude Code cloud, measured 2026-09-12) and are answered with a plain 200 in
others; raw TCP and non-443 ports never do. That last point is why
`cloudflared` and ngrok fail there: they need port 7844 / raw TCP to their
edge and cannot use an HTTP proxy. anontun only ever speaks HTTPS/WSS on 443.

Two things make the CLI work behind such proxies:

**1. Proxy-aware relay connection.** The CLI honours `HTTPS_PROXY` /
`https_proxy` (and `NO_PROXY`): it sends `CONNECT relay-host:443` and runs
TLS + the WebSocket inside. `ANONTUN_PROXY=<url>` forces a proxy,
`ANONTUN_NO_PROXY=1` disables it. A proxy that re-terminates TLS must publish
its CA via `NODE_EXTRA_CA_CERTS`, which Node picks up on its own. The SSE
transport uses Node's built-in `fetch`, which reads `HTTPS_PROXY` only with
`NODE_USE_ENV_PROXY=1` (Node ≥ 22.21).

**2. A second transport that only uses plain HTTPS**, for proxies that refuse
the WebSocket upgrade:

```
npx anontun 3000                    # WebSocket; falls back to sse when the upgrade is refused
ANONTUN_TRANSPORT=sse npx anontun 3000   # testing only: force one transport (ws | sse)
```

- relay → connector: `GET /_connect/sse` is a `text/event-stream`; every frame
  is one `data:` event, with a comment line every 15 s as keepalive.
- connector → relay: `POST /_respond/<token>` with the frame as JSON body and
  the `x-anontun-secret` header (the secret comes with the `registered` event,
  so a public client that knows the token cannot forge responses).
- If the stream drops, the CLI reconnects with `?token=&secret=`; the relay
  keeps the tunnel and queues frames for 20 s.

Public-side WebSockets still work in sse mode: the public client talks WS to
the Worker, and only the connector leg is HTTP.

## What's deliberately omitted in v0

- Streaming bodies (uploads/downloads buffered up to 10 MB)
- Custom subdomain names (tokens are random). Note that without `TUNNEL_HOST` tunnels are path-based
  and apps that emit root-absolute URLs (`/src/main.tsx`, `/@vite/client`) break under `/t/<token>/`
  unless their base path is set to it (`npx anontun --keep-path` forwards the prefix unstripped).
  Both URL forms reach the same tunnel, so `--keep-path` decides per request, from the public
  `Host` header: a path-based request gets the prefix back, a host-based one does not.
- Private tunnels: whoever has a tunnel's URL can use it (opening tunnels can be kept to yourself, see "Links")
- Per-IP rate limiting
- TCP/UDP forwarding (HTTP+WS only)

## Architecture

- `relay/` — Cloudflare Worker + Durable Object (one DO instance per active tunnel, keyed by token).
- `cli/` — Node CLI with the `ws` package. Opens a WS to `/_connect` (or an SSE stream to `/_connect/sse`), listens for framed requests, forwards to localhost.
- Wire format documented in `relay/src/types.ts`.

## License

Apache 2.0, see [LICENSE](LICENSE).
