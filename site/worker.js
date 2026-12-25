// The website: static files (public/), and /cf/, which Deploy with Cloudflare (deploy/) needs. Cloudflare's API takes no requests
// from a web page, so the page sends them here and they are passed on: only the ones a deploy is made of, with the visitor's own token.
// Nothing is stored or logged.
const id = "[0-9a-f]{32}", script = "[a-z0-9][a-z0-9-]{0,62}", acc = `/accounts/${id}/workers`
const MAY = [
  ["GET", "/accounts"], ["GET", "/zones"],
  ["GET", `${acc}/subdomain`], ["PUT", `${acc}/subdomain`],
  ["GET", `${acc}/scripts`], ["PUT", `${acc}/scripts/${script}`], ["GET", `${acc}/scripts/${script}/settings`], ["POST", `${acc}/scripts/${script}/subdomain`],
  ["GET", `${acc}/domains`], ["PUT", `${acc}/scripts/${script}/domains/records`],
  ["GET", `/zones/${id}/workers/routes`], ["POST", `/zones/${id}/workers/routes`],
  ["GET", `/zones/${id}/dns_records`], ["POST", `/zones/${id}/dns_records`],
].map(([method, path]) => [method, new RegExp(`^${path}$`)])
const FORM = { token: ["grant_type", "code", "redirect_uri", "client_id", "code_verifier"], revoke: ["token", "client_id"] }

const no = (status, message) => Response.json({ success: false, errors: [{ code: 0, message }], result: null }, { status, headers: { "cache-control": "no-store" } })
/** Cloudflare's answer, without what is between it and us (cookies, its own headers). */
const passed = (r) => new Response(r.body, { status: r.status, headers: { "content-type": r.headers.get("content-type") ?? "application/json", "cache-control": "no-store" } })

export default {
  async fetch(req, env) {
    const url = new URL(req.url), api = env.CF_API ?? "https://api.cloudflare.com/client/v4", auth = env.CF_AUTH ?? "https://dash.cloudflare.com/oauth2"
    if (!url.pathname.startsWith("/cf/")) return env.ASSETS.fetch(req)
    if (req.headers.get("sec-fetch-site") !== "same-origin") return no(403, "only for this website's own pages")
    const path = url.pathname.slice(3)
    if (path === "/config") return Response.json({ clientId: env.CLIENT_ID || null, public: env.PUBLIC === "yes", authorize: `${auth}/auth` }, { headers: { "cache-control": "no-store" } })
    const form = FORM[path.slice(1)]
    if (form && req.method === "POST") {
      const given = await req.formData(), body = new URLSearchParams(form.flatMap((k) => given.has(k) ? [[k, given.get(k)]] : []))
      if (given.get("client_id") !== env.CLIENT_ID) return no(400, "another client")
      return passed(await fetch(auth + path, { method: "POST", body }))
    }
    const to = path.startsWith("/api/") ? path.slice(4) : "", token = req.headers.get("authorization") ?? ""
    if (!MAY.some(([method, re]) => method === req.method && re.test(to))) return no(404, "not something a deploy needs")
    if (!/^Bearer \S+$/.test(token)) return no(401, "not signed in")
    const type = req.headers.get("content-type")
    return passed(await fetch(api + to + url.search, { method: req.method, headers: { authorization: token, ...(type && { "content-type": type }) }, ...(req.method !== "GET" && { body: await req.arrayBuffer() }) }))
  },
}
