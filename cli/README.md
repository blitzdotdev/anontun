# anontun

Share a local server at a public URL through **your own** relay on Cloudflare. It supports WebSockets and works behind HTTPS proxies like the ones in CI runners and AI sandboxes.

```bash
npx anontun deploy     # set up your relay on Cloudflare (once)
npx anontun 3000
#   https://anontun.you.workers.dev/t/Q7R5X2KMABCD/  → http://localhost:3000
```

To use it from another computer, create an access link. Keep the link secret. You can revoke it at any time:

```bash
npx anontun links add cloud sessions     # prints ANONTUN_RELAY=https://…/<secret> to set on that computer
npx anontun links revoke cloud sessions
```

More: [github.com/blitzdotdev/anontun](https://github.com/blitzdotdev/anontun#deploy-the-relay) and [anontun.aisocket.dev](https://anontun.aisocket.dev).

Options: `--relay <url>` instead of `ANONTUN_RELAY`, `--keep-path` to forward `/t/<token>/…` unstripped, any local URL instead of a port. It follows `HTTPS_PROXY` and `NO_PROXY`. If a proxy blocks WebSockets it switches to plain HTTPS by itself.
