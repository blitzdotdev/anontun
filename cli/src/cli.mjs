#!/usr/bin/env node
// anontun CLI.
//
//   npx anontun <port>
//   npx anontun http://localhost:3000
//   npx anontun deploy
//
// Env:
//   ANONTUN_RELAY      your relay's link (or --relay, or this computer's own, where the relay was deployed from)
//   ANONTUN_KEEP_PATH  1 = same as --keep-path
//   ANONTUN_TRANSPORT  testing only: force "ws" or "sse". Default "auto" —
//                      WebSocket, falling back to SSE + POST when a proxy
//                      refuses the upgrade.

import { startConnector } from "./connector.mjs"
import { deploy } from "./deploy.mjs"
import { admin, links, myLink } from "./relays.mjs"

const args = process.argv.slice(2)
if (args.length === 0 || args[0] === "-h" || args[0] === "--help") {
  console.log(`anontun — anonymous tunnel CLI

Usage:
  anontun deploy                         # once: puts your own relay on your Cloudflare account
  anontun <port>                         # exposes http://localhost:<port>
  anontun http://host:port               # exposes any local URL
  anontun --relay <base-url> <port>      # override relay base URL
  anontun --keep-path <port>             # forward /t/<token>/... unstripped (apps served under that base)

Env:
  ANONTUN_RELAY      your relay's link (or --relay); on the computer that ran
                     anontun deploy it is remembered
  ANONTUN_KEEP_PATH  1 = same as --keep-path

anontun deploy:
  --domain <name>    on a domain of yours, like tunnel.example.com: its link is there,
                     and each tunnel gets a name of its own under it
  --name <name>      the Worker's name (anontun), for a second relay
  --new-password     a new password for its owner; the links stay

anontun links                            # who may open tunnels, and which are open
anontun links add <whose it is>          # a link for a person or a place; shown once
anontun links remove <whose it is>       # it opens nothing any more, its tunnels close
anontun admin                            # the same on a page: its address and password

The relay connection is a WebSocket; behind a proxy that refuses the upgrade
the CLI falls back to plain HTTPS (SSE + POST) on its own. HTTPS_PROXY and
NO_PROXY are honoured.
`)
  process.exit(args.length === 0 ? 1 : 0)
}

const failed = (e) => { console.error(`anontun: ${e?.message ?? e}`); process.exit(1) }
const verb = { deploy, links, admin }[args[0]]
if (verb) {
  await verb(args.slice(1)).catch(failed)
  process.exit(0)
}

let relayBase = process.env.ANONTUN_RELAY
let keepPath = process.env.ANONTUN_KEEP_PATH === "1"
let transport = process.env.ANONTUN_TRANSPORT ?? "auto"
const positional = []
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--relay") { relayBase = args[++i]; continue }
  if (args[i] === "--keep-path") { keepPath = true; continue }
  positional.push(args[i])
}

// There is no shared relay: each person or team deploys their own (relay/). Where it was deployed from, nothing has to be set.
relayBase ||= await myLink().catch(failed)
if (!relayBase) {
  console.error(`anontun: no relay set. Either
  npx anontun deploy                    puts one on your own Cloudflare account (free), once
  ANONTUN_RELAY=<link> npx anontun ${positional[0] ?? "<port>"}   uses one someone gave you the link of`)
  process.exit(1)
}

if (!["ws", "sse", "auto"].includes(transport)) {
  console.error(`anontun: invalid ANONTUN_TRANSPORT: ${transport} (use ws, sse or auto)`)
  process.exit(1)
}

const target = positional[0]
let originUrl
if (/^https?:\/\//.test(target)) originUrl = target.replace(/\/+$/, "")
else if (/^\d+$/.test(target)) originUrl = `http://localhost:${target}`
else { console.error(`anontun: invalid target: ${target}`); process.exit(1) }

startConnector({ relayBase, originUrl, transport, keepPath }).catch((e) => {
  console.error("anontun:", e?.message ?? e)
  process.exit(1)
})
