# TCP/UDP forwarding (not just HTTP+WS)

## Why someone might want this

Today anontun only forwards HTTP and WebSocket — the things CF Workers natively understands. If you want to expose:

- A Postgres server (TCP, port 5432)
- An MQTT broker (TCP, port 1883)
- A game server (UDP)
- A custom binary protocol

…anontun is useless. cloudflared can do TCP via `cloudflared access tcp --hostname host --url tcp://localhost:5432`, but that requires named tunnels (the whole reason we built anontun in the first place).

## How CF could do it

CF Workers has [`connect()`](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/) for outbound TCP, and a relatively new TCP-socket-binding-to-DO feature (in beta last I checked). For UDP, CF added [UDP support to Workers](https://blog.cloudflare.com/workers-udp-support/) in 2024, but it's a separate primitive.

The viable path:

- For **inbound TCP at the edge**, CF doesn't expose this on `*.workers.dev` — you'd need Spectrum (paid) or a TCP listener on a CF DNS record. So **passive TCP forwarding ("anyone can connect to this port") is not feasible on free CF**.
- For **client-initiated streams that LOOK like TCP**, you could ship a userspace TCP-over-WebSocket protocol: client uses a small CLI that takes a token + remote `host:port`, opens a WS to the anontun relay carrying TCP frames, relay forwards to connector, connector dials the local TCP target. This is what wstunnel / chisel do.

## Update 2026-12-02: Workers can now receive TCP

Cloudflare added an inbound [`connect()` handler](https://developers.cloudflare.com/workers/runtime-apis/handlers/connect/) (public beta): a Worker exports `connect(socket, env, ctx)` and gets each TCP connection as a `Socket` with readable and writable streams. Connections arrive two ways: a [Spectrum application with the Worker as its origin](https://developers.cloudflare.com/spectrum/how-to/route-tcp-traffic-to-a-worker/) (public traffic), or another Worker through a service binding (`env.X.connect("host:port")`). An HTTP `CONNECT` to the Worker's public URL does not invoke it.

What that changes for "passive TCP forwarding":

- **Now possible, with Spectrum:** Spectrum port → the relay Worker's `connect()` handler → the tunnel's DO → the connector's WebSocket → the CLI dials `localhost:<port>`. Before, there was no way for a Worker to receive raw TCP at all.
- **Still not on free Cloudflare:** public TCP reaches the handler only through Spectrum, a paid product (arbitrary TCP ports likely need a higher plan; pricing not checked).
- **Routing:** one Spectrum app is one hostname and port for every tunnel. Telling tunnels apart needs TLS SNI (Spectrum Enterprise can terminate TLS; `startTls()` isn't supported on inbound sockets) or a port per tunnel.
- `remoteAddress` carries the original client IP and port (useful for rate limiting); inbound sockets keep TCP half-closes.
- Outbound `connect()` doesn't help here: it can't reach private IPs, localhost or Cloudflare IPs.

So the client-side TCP-over-WebSocket design below stays the free option, and the one that works from sandboxes that only allow HTTPS out. The `connect()` handler is the path if someone needs a plain public `host:port` and is fine paying for Spectrum.

## What to do (if pursued)

Add a third tool to the CLI:

```bash
anontun --tcp 5432       # exposes localhost:5432 over the tunnel
anontun --tcp 0.0.0.0:5432  # bind explicitly
```

And a client-side tool to connect:

```bash
npx anontun connect <url> --local-port 5432
# opens local :5432, forwards all connections through the tunnel
```

Wire frames: `tcp_open { id, addr }`, `tcp_data { id, data_b64 }`, `tcp_close { id }`.

## Open questions

- Worth the scope creep? Original anontun pitch was "expose your local web app to AI agents." TCP forwarding is a different audience.
- If yes, probably its own subcommand and code path — don't entangle with the HTTP/WS path.
- UDP is harder (no connection lifecycle); probably skip unless someone asks.

## Acceptance (if built)

- `anontun --tcp 5432` exposes local Postgres
- Remote client runs `npx anontun connect <url> --local-port 5432` and can `psql -h 127.0.0.1 -p 5432` through the tunnel
- Multiple concurrent TCP connections multiplexed over the single WS
- TLS-over-TCP works (we're just shoveling bytes)
