// The owner's page, at /admin: its links (make one, take one away) and the tunnels that are open (close one).
// One file, nothing loaded from anywhere. Names and addresses are only ever written as text.
export const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>anontun</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect x='3' y='3' width='26' height='26' rx='7' fill='%230e7c6b'/%3E%3C/svg%3E">
<style nonce="{{nonce}}">
:root { color-scheme: light dark; --page: #fcfcfb; --card: #fff; --ink: #1d1d20; --text: #45454a; --muted: #75757b; --rule: #e7e7e4; --accent: #0e7c6b; --on: #fff; --bad: #b3261e; --soft: #eef6f4 }
@media (prefers-color-scheme: dark) { :root { --page: #161618; --card: #1e1e21; --ink: #f1f1ef; --text: #c9c9cc; --muted: #97979d; --rule: #323236; --accent: #4cc2ad; --on: #10201d; --bad: #ff8a80; --soft: #1b2a28 } }
* { box-sizing: border-box } [hidden] { display: none !important }
body { margin: 0; background: var(--page); color: var(--text); font: 15px/1.55 Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; -webkit-font-smoothing: antialiased }
main { max-width: 720px; margin: 0 auto; padding: 48px 20px 80px }
header { display: flex; align-items: baseline; gap: 10px; margin-bottom: 40px } header .grow, .row .grow { flex: 1; min-width: 0 }
h1 { margin: 0; font-size: 17px; font-weight: 600; color: var(--ink) } h2 { margin: 0; font-size: 15px; font-weight: 600; color: var(--ink) }
.muted { color: var(--muted) } .small { font-size: 13px }
section { margin-top: 40px } .head { display: flex; align-items: center; min-height: 36px; margin-bottom: 8px }
ul { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--rule) }
.row { display: flex; align-items: center; gap: 16px; padding: 12px 0; border-bottom: 1px solid var(--rule) }
.row b { font-weight: 500; color: var(--ink); overflow-wrap: anywhere } .row a { color: var(--ink); overflow-wrap: anywhere; text-underline-offset: 3px; text-decoration-color: var(--rule) } .row a:hover { text-decoration-color: currentColor }
button, input { font: inherit; border-radius: 8px } button { cursor: pointer; border: 1px solid var(--rule); background: var(--card); color: var(--ink); padding: 6px 12px; white-space: nowrap }
button:hover { border-color: var(--muted) } button.main { background: var(--accent); border-color: var(--accent); color: var(--on); font-weight: 500 } button.quiet { border-color: transparent; background: none; color: var(--muted) } button.quiet:hover { color: var(--ink) }
button.sure { color: var(--bad); border-color: var(--bad) } button:disabled { opacity: .55; cursor: default }
input { width: 100%; border: 1px solid var(--rule); background: var(--card); color: var(--ink); padding: 8px 12px } :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px }
form { display: flex; gap: 8px; margin: 0 0 16px } .new { background: var(--soft); border-radius: 12px; padding: 16px; margin-bottom: 16px } .new p { margin: 0 0 10px } .new p:last-child { margin: 10px 0 0 }
.copy { display: flex; gap: 8px } .copy code { flex: 1; min-width: 0; overflow-wrap: anywhere; background: var(--card); border: 1px solid var(--rule); border-radius: 8px; padding: 8px 12px; font: 13px/1.5 ui-monospace, Menlo, monospace; color: var(--ink) }
#in { max-width: 340px; margin: 14vh auto 0 } #in form { flex-direction: column; margin-top: 20px } .err { color: var(--bad); margin: 8px 0 0 } .empty { padding: 14px 0; border-bottom: 1px solid var(--rule); color: var(--muted) }
@media (max-width: 520px) { .copy { flex-direction: column } .row { gap: 8px } }
</style>
</head>
<body>
<main>
  <div id="in" hidden>
    <h1>anontun</h1>
    <p class="muted">The owner's password is what <code>anontun deploy</code> gave you. <code>npx anontun admin</code> shows it again.</p>
    <form><input type="text" name="username" autocomplete="username" value="owner" hidden><input type="password" name="password" aria-label="Owner's password" placeholder="Owner's password" autocomplete="current-password" required><button class="main">Sign in</button></form>
    <p class="err" role="alert"></p>
  </div>
  <div id="app" hidden>
    <header><h1>anontun</h1><span class="muted" id="host"></span><span class="grow"></span><button class="quiet" id="out">Sign out</button></header>
    <section>
      <div class="head"><h2 class="grow">Links</h2></div>
      <p class="muted">Who has a link can open tunnels here. Make one for each person or place, so you can take one away without the others.</p>
      <form id="add"><input name="name" aria-label="Whose link it is" placeholder="Whose is it? Sam, my Mac, cloud sessions…" maxlength="60" autocomplete="off" required><button class="main">New link</button></form>
      <div class="new" id="made" role="status" hidden><p><b></b>: copy it now, it isn't shown again.</p><div class="copy"><code></code><button class="main">Copy</button></div><p class="small muted">Set it where tunnels are opened, then run <code>npx anontun 3000</code> there.</p></div>
      <p class="err" role="alert" id="err"></p>
      <ul id="links"></ul>
    </section>
    <section><div class="head"><h2>Open now</h2></div><ul id="tunnels"></ul></section>
  </div>
</main>
<script type="module" nonce="{{nonce}}">
const $ = (s, at = document) => at.querySelector(s), el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e }
const ago = (t) => { if (!t) return 'never used'; const s = (Date.now() - t) / 1000; for (const [n, w] of [[86400, 'day'], [3600, 'hour'], [60, 'minute']]) if (s >= n) return plural(Math.floor(s / n), w) + ' ago'; return 'just now' }
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's')
async function api(path, method = 'GET', body) {
  const r = await fetch('/admin/api' + path, { method, ...(body && { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) }).catch(() => { throw new Error("The relay can't be reached") })
  const x = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(x.error?.message ?? 'It failed: ' + r.status), { status: r.status }); return x
}
const show = (on) => { $('#in').hidden = on; $('#app').hidden = !on; if (!on) { $('#in input[type=password]').value = ''; $('#in input[type=password]').focus() } }
const say = (e) => { if (e?.status === 401) return show(false); $('#err').textContent = e?.message ?? '' }
/** Asks once more on the button itself; it goes back after a while. */
const sure = (label, ask, name, go) => { const b = el('button', { className: 'quiet', textContent: label, ariaLabel: label + ' ' + name }); let t
  b.onclick = async () => { if (!b.classList.contains('sure')) { b.className = 'sure'; b.textContent = ask; b.ariaLabel = ask + ' ' + name; t = setTimeout(() => { b.className = 'quiet'; b.textContent = label; b.ariaLabel = label + ' ' + name }, 5000); return } clearTimeout(t); b.disabled = true; try { await go(); await load(true) } catch (e) { b.disabled = false; say(e) } }; return b }
let last = ''
async function load(now = false) {
  let x; try { x = await api('') } catch (e) { return e.status === 401 ? show(false) : say(e) }
  show(true); say()
  const names = new Map(x.links.map((l) => [l.id, l.name])), count = (id) => x.tunnels.filter((t) => t.link === id).length
  // drawn again only when something is different, and not under a question that waits for an answer
  const key = JSON.stringify(x) + Math.floor(Date.now() / 60000); if (!now && (key === last || $('.sure'))) return; last = key
  $('#links').replaceChildren(...x.links.map((l) => { const n = count(l.id); return el('li', { className: 'row' }, el('div', { className: 'grow' }, el('b', { textContent: l.name }), el('div', { className: 'small muted', textContent: (l.used ? 'used ' : '') + ago(l.used) + (n ? ', ' + plural(n, 'tunnel') + ' open' : '') })), sure('Remove', n ? 'Remove, and close ' + plural(n, 'tunnel') + '?' : 'Remove?', l.name, () => { if ($('#made b').textContent === l.name) $('#made').hidden = true; return api('/links/' + l.id, 'DELETE') })) }))
  if (!x.links.length) $('#links').append(el('li', { className: 'empty', textContent: 'No links yet, so nobody can open a tunnel.' }))
  $('#tunnels').replaceChildren(...x.tunnels.map((t) => el('li', { className: 'row' }, el('div', { className: 'grow' }, el('a', { href: t.url, target: '_blank', rel: 'noopener noreferrer', textContent: t.url.replace('https://', '').replace(/[/]$/, '') }), el('div', { className: 'small muted', textContent: (names.get(t.link) ?? '') + ', opened ' + ago(t.opened) })), sure('Close', 'Close it?', t.url, () => api('/tunnels/' + t.token, 'DELETE')))))
  if (!x.tunnels.length) $('#tunnels').append(el('li', { className: 'empty', textContent: 'No tunnel is open.' }))
}
$('#host').textContent = location.host
$('#in form').onsubmit = async (e) => { e.preventDefault(); const f = e.target, b = $('button', f); b.disabled = true; $('#in .err').textContent = ''; try { await api('/session', 'POST', { password: f.password.value }); await load(true) } catch (e) { $('#in .err').textContent = e.message } finally { b.disabled = false } }
$('#out').onclick = async () => { try { await api('/session', 'DELETE'); $('#made').hidden = true; $('#made code').textContent = ''; last = ''; show(false) } catch (e) { say(e) } }
$('#add').onsubmit = async (e) => { e.preventDefault(); const f = e.target, b = $('button', f); b.disabled = true
  try { const l = await api('/links', 'POST', { name: f.name.value }); f.reset(); $('#made b').textContent = l.name; $('#made code').textContent = 'ANONTUN_RELAY=' + location.origin + '/' + l.secret; $('#made button').textContent = 'Copy'; $('#made').hidden = false; await load(true) } catch (e) { say(e) } finally { b.disabled = false } }
$('#made button').onclick = async (e) => { const b = e.target; try { await navigator.clipboard.writeText($('#made code').textContent); b.textContent = 'Copied' } catch { getSelection().selectAllChildren($('#made code')) } }
setInterval(() => { if (!document.hidden && !$('#app').hidden) load() }, 5000); document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('#app').hidden) load() })
load()
</script>
</body>
</html>
`
