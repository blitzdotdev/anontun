const $ = (s, at = document) => at.querySelector(s)
const el = (tag, props = {}, ...kids) => { const { className, textContent, onclick, ...attrs } = props, e = document.createElement(tag); if (className) e.className = className; if (textContent !== undefined) e.textContent = textContent; if (onclick) e.onclick = onclick; for (const [k, v] of Object.entries(attrs)) if (v !== undefined) e.setAttribute(k, v); e.append(...kids.flat().filter((k) => k !== null)); return e }
const icon = (name) => $(`#icons [data-icon="${name}"]`).cloneNode(true)
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`
const ago = (t) => { const s = (Date.now() - t) / 1000; for (const [n, w] of [[86400, "day"], [3600, "hour"], [60, "minute"]]) if (s >= n) return `${plural(Math.floor(s / n), w)} ago`; return "just now" }
const when = (t, none) => t ? el("span", { title: new Date(t).toLocaleString(), textContent: ago(t) }) : el("span", { className: "bp6-text-muted", textContent: none })

async function api(path, method = "GET", body) {
  const r = await fetch(`/admin/api${path}`, { method, ...(body && { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) }).catch(() => { throw new Error("The relay can't be reached") })
  const x = await r.json().catch(() => ({}))
  if (!r.ok) throw Object.assign(new Error(x.error?.message ?? `It failed: ${r.status}`), { status: r.status })
  return x
}
const show = (on) => { $("#in").hidden = on; $("#app").hidden = !on; if (!on) { $("#password").value = ""; $("#password").focus() } }
const say = (e, at = "#err") => { if (at === "#err" && e?.status === 401) return show(false); $(at).hidden = !e; $("span", $(at)) ? $("span", $(at)).textContent = e?.message ?? "" : $(at).textContent = e?.message ?? "" }
const button = (name, words, props) => el("button", { type: "button", ...props, className: `bp6-button bp6-minimal bp6-small ${props.className ?? ""}`, title: words ? undefined : props["aria-label"] }, icon(name), words ? el("span", { className: "bp6-button-text", textContent: words }) : null)

/** Asks once more on the button itself; it goes back after a while. */
function sure(name, label, ask, whose, go) {
  let t; const b = button(name, "", { "aria-label": `${label} ${whose}`, onclick: async () => {
    if (!b.classList.contains("sure")) {
      b.className = "bp6-button bp6-small bp6-intent-danger sure"; b.replaceChildren(el("span", { className: "bp6-button-text", textContent: ask })); b.setAttribute("aria-label", `${ask} ${whose}`)
      t = setTimeout(back, 5000); return
    }
    clearTimeout(t); b.disabled = true
    try { await go(); await load(true) } catch (e) { b.disabled = false; back(); say(e) }
  } })
  const back = () => { b.className = "bp6-button bp6-minimal bp6-small"; b.replaceChildren(icon(name)); b.setAttribute("aria-label", `${label} ${whose}`) }
  return b
}
const copied = (b, text) => navigator.clipboard.writeText(text).then(() => { const was = [...b.childNodes]; b.replaceChildren(icon("tick"), ...(was.length > 1 ? [el("span", { className: "bp6-button-text", textContent: "Copied" })] : [])); setTimeout(() => b.replaceChildren(...was), 1500) })
const table = (heads, rows) => el("table", { className: "bp6-html-table" }, el("thead", {}, el("tr", {}, heads.map((h) => el("th", { scope: "col", textContent: h })))), el("tbody", {}, rows))
const nothing = (name, title, text) => el("div", { className: "bp6-non-ideal-state" }, el("div", { className: "bp6-non-ideal-state-visual" }, icon(name)), el("div", { className: "bp6-non-ideal-state-text" }, el("h4", { className: "bp6-heading", textContent: title, role: "heading", "aria-level": "3" }), el("div", { textContent: text })))

let last = ""
async function load(now = false) {
  let x; try { x = await api("") } catch (e) { return e.status === 401 ? show(false) : say(e) }
  show(true); say()
  // drawn again only when something is different, and not under a question that waits for an answer
  const key = JSON.stringify(x) + Math.floor(Date.now() / 60000); if (!now && (key === last || $(".sure"))) return; last = key
  const names = new Map(x.links.map((l) => [l.id, l.name]))
  $("#links").replaceChildren(x.links.length ? table(["Name", "Last used", "Tunnels", ""], x.links.map((l) => {
    const n = x.tunnels.filter((t) => t.link === l.id).length
    return el("tr", {}, el("td", { className: "name", textContent: l.name }), el("td", { className: "when" }, when(l.used, "Never")), el("td", {}, n ? el("span", { className: "bp6-tag bp6-minimal bp6-intent-success", textContent: `${n} open` }) : null),
      el("td", {}, sure("trash", "Remove", n ? `Remove, and close ${plural(n, "tunnel")}?` : "Remove?", l.name, () => { if ($("#made").dataset.of === l.id) forget(); return api(`/links/${l.id}`, "DELETE") })))
  })) : nothing("key", "No links yet", "So nobody can open a tunnel. Make the first one."))
  $("#tunnels").replaceChildren(x.tunnels.length ? table(["Address", "Opened with", "Opened", ""], x.tunnels.map((t) => {
    const copy = button("duplicate", "", { "aria-label": `Copy the address ${t.url}`, onclick: () => copied(copy, t.url).catch(say) })
    return el("tr", {}, el("td", { className: "address" }, el("a", { href: t.url, target: "_blank", rel: "noopener noreferrer", textContent: t.url.replace("https://", "").replace(/\/$/, "") })), el("td", {}, el("span", { className: "bp6-tag bp6-minimal", textContent: names.get(t.link) ?? "" })), el("td", { className: "when" }, when(t.opened)),
      el("td", {}, copy, sure("cross", "Close", "Close it?", t.url, () => api(`/tunnels/${t.token}`, "DELETE"))))
  })) : nothing("offline", "No tunnel is open", "They show here while npx anontun runs somewhere."))
  $("#count").textContent = x.tunnels.length ? `${x.tunnels.length} open` : ""; $("#count").hidden = !x.tunnels.length
}

const dark = matchMedia("(prefers-color-scheme: dark)"), theme = () => document.body.classList.toggle("bp6-dark", dark.matches); theme(); dark.addEventListener("change", theme)
for (const h of document.querySelectorAll(".host")) h.textContent = location.host
const forget = () => { $("#made").hidden = true; $("#made pre").textContent = ""; $("#made").dataset.of = "" }
const adding = (on) => { $("#add").hidden = !on; $("#new").hidden = on; $("#new").setAttribute("aria-expanded", on); say(null, "#taken"); if (on) $("#whose").focus(); else $("#add").reset() }

$("#sign").onsubmit = async (e) => {
  e.preventDefault(); const b = $("#sign > button"); b.disabled = true; say(null, "#wrong")
  try { await api("/session", "POST", { password: $("#password").value }); await load(true) } catch (e) { say(e, "#wrong"); $("#password").select() } finally { b.disabled = false }
}
$("#eye").onclick = () => { const on = $("#password").type === "password"; $("#password").type = on ? "text" : "password"; $("#eye").setAttribute("aria-pressed", on) }
$("#out").onclick = async () => { try { await api("/session", "DELETE"); forget(); adding(false); last = ""; show(false) } catch (e) { say(e) } }
$("#new").onclick = () => adding(true); $("#cancel").onclick = () => { adding(false); $("#new").focus() }
$("#add").onkeydown = (e) => { if (e.key === "Escape") $("#cancel").click() }
$("#add").onsubmit = async (e) => {
  e.preventDefault(); const b = $("button", $("#add")); b.disabled = true
  try {
    const l = await api("/links", "POST", { name: $("#whose").value })
    $("#made h5").textContent = `A link for ${l.name}`; $("#made pre").textContent = `ANONTUN_RELAY=${location.origin}/${l.secret}`; $("#made").dataset.of = l.id; $("#made").hidden = false; adding(false); $("#copy").focus(); await load(true)
  } catch (e) { e.status === 401 ? say(e) : say(e, "#taken") } finally { b.disabled = false }
}
$("#copy").onclick = () => copied($("#copy"), $("#made pre").textContent).catch(() => getSelection().selectAllChildren($("#made pre")))
$("#done").onclick = forget
const again = () => { if (!document.hidden && !$("#app").hidden) load() }; setInterval(again, 5000); document.addEventListener("visibilitychange", again)
load()
