# anontun

Share a local server at a public URL through a relay on your own Cloudflare account. You set up the relay once. After that, anyone you give an
access link to can open tunnels, including your AI agents. They don't need an account.

Website: [anontun.aisocket.dev](https://anontun.aisocket.dev) (source in `site/`). There is no shared public relay: you deploy your own.

```
[your laptop / agent]              [your CF Worker]              [public]
                                                                  
  npx anontun 3000  ──WS──▶  https://my-anontun.workers.dev/_connect
                                                                  
                             registered: token=abc123def456       ←  any HTTP/WS
                             URL: …/t/abc123def456/                  to that URL
```

## Why

Cloudflare's free quick tunnels (`*.trycloudflare.com`) are unreliable for WebSockets and have tight limits. Named tunnels work well, but you have to
run `cloudflared login` on every machine.

With anontun you host the relay yourself and set it up once. Everyone else only needs an access link.

## Deploy the relay

You need Node 22.19 or newer and a Cloudflare account. The free plan is enough.

```bash
npx anontun deploy
```

This signs you in to Cloudflare and deploys the relay to your account. It also creates your admin password and saves it in
`~/.config/anontun/relays.json`. You can now run `npx anontun 3000` on this computer.

You can also deploy from your browser at `/deploy/` on the website.

- To update the relay, run `npx anontun@latest deploy`. Your password and access links stay the same.
- To run a second relay, add `--name <name>`.
- If you have several Cloudflare accounts, it asks which one to use. You can also set `CLOUDFLARE_ACCOUNT_ID`.

To deploy from this repo, run `npm install && npm run build && node cli/src/cli.mjs deploy`. If you want a relay that anyone can use without an access
link, run `npx wrangler deploy` in `relay/`.

### Access links

Only people with an access link can open tunnels. Give each person or device their own link so you can revoke them one at a time.

```bash
npx anontun links add cloud sessions       # prints ANONTUN_RELAY=https://.../<secret> to set on that computer
npx anontun links                          # list access links and active tunnels
npx anontun links revoke cloud sessions    # revoke it and close its tunnels
```

**Keep access links secret.** Treat them like passwords and don't commit them to a repo. Tunnel URLs never contain the access link. The tunnels
themselves are public, so anyone with a tunnel's URL can reach the server behind it.

You can do the same on the admin page. Run `npx anontun admin` to see its address and password. If you use your own domain, the admin page is at the
relay's address. On workers.dev it gets its own address from a second Worker called `anontun-admin`. That's because tunnels share the relay's address
there, and a page opened through a tunnel could otherwise use your sign-in.

The relay keeps the list of links in a Durable Object on your account. It stores the name of each link, a hash of its secret and when it was created and
last used. The admin password can't open tunnels and access links can't manage anything. If your password leaks, run
`npx anontun deploy --new-password`. This signs everyone out of the admin page. Access links keep working.

### Use your own domain

```bash
npx anontun deploy --domain tunnel.example.com
```

The domain (`example.com`) has to be on the same Cloudflare account. Each tunnel then gets its own subdomain like `https://<token>.tunnel.example.com/`.
Most web apps need this because their paths stay the same.

The command sets up the address, the certificate and the route. You also need one DNS record for the subdomains: `A *.tunnel.example.com 192.0.2.1`,
proxied. Nothing ever connects to that IP address. When you run the command in a terminal, it offers to add the record for you and asks you to sign in to
Cloudflare once more. Otherwise you can add it yourself and run the command again.

Until the subdomains work, tunnels use `https://tunnel.example.com/t/<token>/`. Cloudflare only guarantees a certificate for `tunnel.example.com`. In our
experience it covers `*.tunnel.example.com` too. If yours doesn't, tunnels keep using the longer address.

The next time you run `anontun deploy` it remembers your domain. The workers.dev address keeps working. If another site already uses the domain, the command
asks before replacing it. In a script it stops instead.

## Test

```bash
npm install
npm test                                   # boots wrangler dev + an origin + the CLI, ~90 s
RELAY=https://your-relay npm test          # same suite against a deployed relay (use an access link if it has an admin password)
```

## Use the CLI

The computer you deployed from is ready to use. On other computers, set `ANONTUN_RELAY` to your access link or pass it with `--relay`.

```bash
npx anontun 3000
#   https://anontun.YOURNAME.workers.dev/t/Q7R5X2KMABCD/
#
#   → http://localhost:3000
#
#   (Ctrl-C to stop)
```

Anyone can now open that URL. Press Ctrl-C to close the tunnel.

## What works

- All HTTP methods, request + response headers passed through (each cookie as its own `Set-Cookie`)
- Request/response bodies up to 10 MB (v0 cap)
- WebSocket upgrades end-to-end (the bit that breaks on `*.trycloudflare.com`), including the
  requested subprotocol (`Sec-WebSocket-Protocol`, e.g. Vite's `vite-hmr`)
- Each CLI process opens one tunnel for one local server. You get a new random address every time
- Works behind proxies that refuse WebSocket upgrades: the CLI falls back to
  plain HTTPS (SSE + POST) by itself (see below)
- A subdomain for each tunnel (`https://<token>.tunnel.example.com/`) if you use your own domain. Without one, tunnels use `/t/<token>/`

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
- Private tunnels. Anyone with a tunnel's URL can use it
- Per-IP rate limiting
- TCP/UDP forwarding (HTTP+WS only)

## Architecture

- `relay/` — Cloudflare Worker + Durable Object (one DO instance per active tunnel, keyed by token).
- `cli/` — Node CLI with the `ws` package. Opens a WS to `/_connect` (or an SSE stream to `/_connect/sse`), listens for framed requests, forwards to localhost.
- Wire format documented in `relay/src/types.ts`.

## License

Apache 2.0, see [LICENSE](LICENSE).
