# Website

Source for [anontun.aisocket.dev](https://anontun.aisocket.dev): a page, and Deploy with Cloudflare (`/deploy/`).

| File | What it is |
|---|---|
| `page.html` | The page, with `<!--FIGURE-->` and `<!--FIGURE_CSS-->` slots. |
| `figure.mjs` | Fig 1, one request through a tunnel, drawn as SVG. |
| `deploy/` | Deploy with Cloudflare: what `anontun deploy` does, from a browser. |
| `worker.js` | Passes that page's requests on to Cloudflare, only the ones a deploy is made of. Stores and logs nothing. |
| `build.mjs` | Writes `public/index.html`, `public/deploy/` and `public/relay/`: `npm run build && node site/build.mjs`. |
| `public/` | What is served. `fonts/` holds subsets of Inter and Newsreader Italic (SIL Open Font License, `fonts/LICENSE.txt`). |
| `wrangler.jsonc` | The Worker on `anontun.aisocket.dev`. Deploy from this folder: `npx wrangler deploy` (it builds first). |

Commit `public/index.html` after building. Test: `node test/site.mjs`.

## Deploy with Cloudflare

It signs visitors in with an [OAuth client](https://developers.cloudflare.com/fundamentals/oauth/create-an-oauth-client/) on our Cloudflare account. Without one,
`/deploy/` says how to deploy from a terminal. To register it, once: Cloudflare dashboard, Manage Account, OAuth clients, Create client.

| Field | Value |
|---|---|
| Client name | `anontun` |
| Response type, grant type | Code, Authorization Code (no refresh token) |
| Token authentication method | None (PKCE) |
| Redirect URL | `https://anontun.aisocket.dev/deploy/` (with the last `/`) |
| Client URL | `https://anontun.aisocket.dev` |
| Scopes, all required | `account.read` `workers-scripts.write` |
| Scopes, optional | `zone.read` `workers-routes.write` `dns.write` |

Put its Client ID (not a secret) into `CLIENT_ID` in `wrangler.jsonc` and deploy. Until the client is made public only members of our account can
use it, and the home page doesn't show the button: try `/deploy/` then. To make it public: a logo, the DNS record that proves the domain is ours, and
Change Visibility, which can't be undone. Then `PUBLIC: "yes"`.
