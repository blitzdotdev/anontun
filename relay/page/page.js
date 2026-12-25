const $ = (s, at = document) => at.querySelector(s)
const el = (tag, props = {}, ...kids) => { const { className, textContent, onclick, ...attrs } = props, e = document.createElement(tag); if (className) e.className = className; if (textContent !== undefined) e.textContent = textContent; if (onclick) e.onclick = onclick; for (const [k, v] of Object.entries(attrs)) if (v !== undefined) e.setAttribute(k, v); e.append(...kids.flat().filter((k) => k !== null)); return e }
const icon = (name) => $(`#icons [data-icon="${name}"]`).cloneNode(true)
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`
const ago = (t) => { const s = (Date.now() - t) / 1000; for (const [n, w] of [[86400, "day"], [3600, "hour"], [60, "minute"]]) if (s >= n) return `${plural(Math.floor(s / n), w)} ago`; return "just now" }

async function api(path, method = "GET", body) {
  const r = await fetch(`/admin/api${path}`, { method, ...(body && { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) }).catch(() => { throw new Error("Can't reach the relay") })
  const x = await r.json().catch(() => ({}))
  if (!r.ok) throw Object.assign(new Error(x.error?.message ?? `Something went wrong (${r.status})`), { status: r.status })
  return x
}
const show = (on) => { if ($("#in").hidden === on && $("#app").hidden === !on) return; $("#in").hidden = on; $("#app").hidden = $("#out").hidden = !on; if (!on) { $("#password").value = ""; $("#password").focus() } }
const say = (e, at = "#err") => { if (at === "#err" && e?.status === 401) return show(false); $(at).hidden = !e; $(at).textContent = e?.message ?? "" }

/** A button that asks once more, on itself, and goes back after a while. first(): what it is until then. */
function sure(first, ask, whose, label, go) {
  let t; const b = first(), was = { className: b.className, kids: [...b.childNodes], name: b.getAttribute("aria-label") }
  const back = () => { b.className = was.className; b.replaceChildren(...was.kids); b.setAttribute("aria-label", was.name) }
  b.setAttribute("aria-label", was.name = `${label} ${whose}`)
  b.onclick = async () => {
    if (!b.classList.contains("sure")) { b.className = "small sure"; b.textContent = ask; b.setAttribute("aria-label", `${ask} ${whose}`); t = setTimeout(back, 5000); return }
    clearTimeout(t); b.disabled = true
    try { await go(); await load(true) } catch (e) { b.disabled = false; back(); say(e) }
  }
  return b
}
/** Copies, and says so in the button's icon. */
const copy = async (b, text) => { await navigator.clipboard.writeText(text); const i = $("svg", b), done = icon("check"); i.replaceWith(done); setTimeout(() => done.replaceWith(i), 1500) }
const badge = (name) => el("span", { className: "badge", "aria-hidden": "true", textContent: [...name.trim()][0]?.toUpperCase() ?? "" })
/** Each link has a colour of its own, here and on what it opened. (Set by script: the page's policy allows no style attributes.) */
const tinted = (e, n) => { e.style.setProperty("--tint", `var(--t${n % 5})`); e.style.setProperty("--hue", `var(--i${n % 5})`); return e }

let last = ""
async function load(now = false) {
  let x; try { x = await api("") } catch (e) { return e.status === 401 ? show(false) : say(e) }
  show(true); say()
  // drawn again only when something is different, and not under a question that waits for an answer
  const key = JSON.stringify(x) + Math.floor(Date.now() / 60000); if (!now && (key === last || $(".sure"))) return; last = key
  const at = new Map(x.links.map((l) => [l.id, l]))
  $("#tunnels").replaceChildren(...x.tunnels.map((t) => {
    const { name = "", n = 0 } = at.get(t.link) ?? {}, [first, ...rest] = new URL(t.url).host.split("."), c = el("button", { type: "button", className: "icon", "aria-label": `Copy ${t.url}`, onclick: () => copy(c, t.url).catch(say) }, icon("copy"))
    return tinted(el("article", { className: "tunnel" },
      el("div", { className: "show" }, picture(t, n), el("a", { className: "url", title: t.url, href: t.url, target: "_blank", rel: "noopener noreferrer" }, el("span", {}, first, el("i", { textContent: `.${rest.join(".")}` })), icon("arrow-up-right"))),
      el("div", { className: "foot" }, el("div", {}, el("span", { className: "name", textContent: name }), el("span", { className: "label", title: new Date(t.opened).toLocaleString(), textContent: `Opened ${ago(t.opened)}` })), c, sure(() => el("button", { type: "button", className: "icon" }, icon("x")), "Close tunnel?", t.url, "Close", () => api(`/tunnels/${t.token}`, "DELETE")))), n)
  }))
  if (!x.tunnels.length) $("#tunnels").append(el("div", { className: "none" }, el("h2", { textContent: "No active tunnels" }), el("p", { textContent: "To open one, run this on any computer with an access link:" }), el("code", { textContent: "npx anontun 3000" })))
  $("#links").replaceChildren(...x.links.map((l) => {
    const open = x.tunnels.filter((t) => t.link === l.id).length
    return tinted(el("li", {}, badge(l.name), el("div", {}, el("span", { className: "name", textContent: l.name }), el("span", { className: "label", title: l.used ? new Date(l.used).toLocaleString() : undefined, textContent: open ? plural(open, "active tunnel") : l.used ? `Last used ${ago(l.used)}` : "Never used" })),
      sure(() => el("button", { type: "button", className: "small bare", textContent: "Revoke" }), open ? `Revoke and close ${plural(open, "tunnel")}?` : "Revoke link?", l.name, "Revoke", () => { if ($("#made").dataset.of === l.id) forget(); return api(`/links/${l.id}`, "DELETE") })), l.n)
  }))
  if (!x.links.length) $("#links").append(el("li", { className: "empty", textContent: "No access links yet" }))
}

const relay = document.body.dataset.relay // the page can have an address of its own (relay/admin)
for (const h of document.querySelectorAll(".host")) h.textContent = new URL(relay).host
const forget = () => { $("#made").hidden = true; $("#made pre").textContent = ""; $("#made").dataset.of = "" }

$("#sign").onsubmit = async (e) => {
  e.preventDefault(); const b = $("#sign .main"); b.disabled = true; say(null, "#wrong")
  try { await api("/session", "POST", { password: $("#password").value }); await load(true) } catch (e) { say(e, "#wrong"); $("#password").select() } finally { b.disabled = false }
}
$("#eye").onclick = () => { const on = $("#password").type === "password"; $("#password").type = on ? "text" : "password"; $("#eye").setAttribute("aria-pressed", on) }
$("#out").onclick = async () => { try { await api("/session", "DELETE"); forget(); $("#add").reset(); last = ""; show(false) } catch (e) { say(e) } }
$("#add").onsubmit = async (e) => {
  e.preventDefault(); const b = $("#add button"); b.disabled = true; say(null, "#taken")
  try {
    const l = await api("/links", "POST", { name: $("#whose").value })
    $("#made h3").textContent = `Access link for ${l.name}`; $("#made pre").textContent = `ANONTUN_RELAY=${relay}/${l.secret}`; $("#made").dataset.of = l.id; $("#made").hidden = false; $("#add").reset(); $("#copy").focus(); await load(true)
  } catch (e) { e.status === 401 ? say(e) : say(e, "#taken") } finally { b.disabled = false }
}
$("#copy").onclick = () => copy($("#copy"), $("#made pre").textContent).catch(() => getSelection().selectAllChildren($("#made pre")))
$("#done").onclick = forget
const again = () => { if (!document.hidden && !$("#app").hidden) load() }; setInterval(again, 5000); night.onchange = () => { if (!$("#app").hidden) load(true) }; document.addEventListener("visibilitychange", again)
load()
