// The picture on a tunnel's card: one of four, drawn from the tunnel's own name in the colour of its link, for the light page and the dark one.
const chance = (t) => { let a = 2166136261; for (const c of t) a = Math.imul(a ^ c.charCodeAt(0), 16777619); return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let x = Math.imul(a ^ a >>> 15, 1 | a); x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x; return ((x ^ x >>> 14) >>> 0) / 4294967296 } }
const c = (h, s, l, a = 1) => `hsl(${h} ${s}% ${l}% / ${a})`, W = 340, H = 190, svg = (b) => `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true" preserveAspectRatio="xMidYMid slice">${b}</svg>`, mix = (a, b, t) => a + (b - a) * t
const arch = (x, y, w, h) => `M${x - w / 2} ${y}V${y - h + w / 2}A${w / 2} ${w / 2} 0 0 1 ${x + w / 2} ${y - h + w / 2}V${y}Z`
const DRAW = {
  // looking into the tunnel: rings, and the light at the end of it
  light(t, h, dark, id) { const r = chance(t), n = 9, cx = W / 2 + (r() - .5) * 50; let b = `<rect width="${W}" height="${H}" fill="${dark ? c(h, 34, 11) : c(h, 70, 91)}"/>`
    for (let i = 0; i < n; i++) { const k = i / (n - 1), w = mix(430, 34, Math.pow(k, .72)), x = mix(W / 2, cx, k); b += `<path d="${arch(x, H + 30 - 112 * k, w, w * .86)}${i < n - 1 ? `M${x - w / 2} ${H + 29 - 112 * k}h${w}V${H}h${-w}Z` : ""}" fill="${dark ? c(h + k * 16, mix(40, 92, k), mix(14, 72, Math.pow(k, 1.9))) : c(h + k * 10, mix(74, 88, k), mix(88, 60, Math.pow(k, .9)))}"/>` }
    b += `<path d="${arch(cx, 108, 20, 22)}" fill="${dark ? c(h + 30, 100, 94) : '#fff'}"/>`; return svg(b) },
  // hills, and the way through them; day in the light, night in the dark
  hills(t, h, dark, id) { const r = chance(t), sx = 50 + r() * 240, sy = 34 + r() * 26; let b = `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${dark ? c(h, 45, 12) : c(h, 85, 93)}"/><stop offset="1" stop-color="${dark ? c(h + 14, 48, 26) : c(h + 16, 88, 82)}"/></linearGradient></defs><rect width="${W}" height="${H}" fill="url(#${id})"/>`
    if (dark) for (let i = 0; i < 34; i++) b += `<circle cx="${r() * W}" cy="${r() * 100}" r="${.5 + r() * .8}" fill="#fff" opacity="${.25 + r() * .6}"/>`
    b += `<circle cx="${sx}" cy="${sy}" r="15" fill="${dark ? c(h + 20, 60, 90) : '#fff'}"/>`; if (dark) b += `<circle cx="${sx + 6}" cy="${sy - 4}" r="13" fill="${c(h, 45, 14)}"/>`
    const layer = (base, amp, fill) => { let d = `M0 ${H}`, y = []; for (let i = 0; i <= 5; i++) y.push(base - r() * amp); d += `L0 ${y[0]}`; for (let i = 0; i < 5; i++) { const x0 = i * W / 5, x1 = (i + 1) * W / 5, m = (x0 + x1) / 2; d += `C${m} ${y[i]} ${m} ${y[i + 1]} ${x1} ${y[i + 1]}` } b += `<path d="${d}V${H}Z" fill="${fill}"/>` }
    layer(96, 44, dark ? c(h + 6, 36, 24) : c(h + 6, 62, 78)); layer(116, 34, dark ? c(h, 38, 18) : c(h, 56, 68))
    const m = W / 2 + (r() - .5) * 110; b += `<path d="M0 ${H}V122C${m - 130} 122 ${m - 78} 40 ${m} 38S${m + 130} 122 ${W} 122V${H}Z" fill="${dark ? c(h - 4, 42, 14) : c(h - 4, 52, 56)}"/>`
    b += `<path d="M0 ${H}V122Q${m} 112 ${W} 122V${H}Z" fill="${dark ? c(h - 6, 42, 9) : c(h - 6, 50, 45)}"/>`
    if (dark) b += `<path d="M${m - 20} 118L${m - 74} ${H}H${m + 74}L${m + 20} 118Z" fill="${c(46, 100, 78)}" opacity=".16"/>`
    b += `<path d="${arch(m, 119, 52, 50)}" fill="${dark ? c(h, 26, 32) : c(h, 60, 90)}"/><path d="${arch(m, 119, 42, 45)}" fill="${dark ? c(42, 100, 68) : c(h, 45, 26)}"/><path d="${arch(m, 119, 27, 32)}" fill="${dark ? c(48, 100, 88) : c(h, 48, 17)}"/>`; return svg(b) },
  // everything that comes, through one place, and out again
  strands(t, h, dark, id) { const r = chance(t), n = 26, cx = W / 2, cy = 74; let b = `<rect width="${W}" height="${H}" fill="${dark ? c(h, 36, 10) : c(h, 75, 96)}"/>`
    for (let i = 0; i < n; i++) { const a = mix(-30, H + 30, i / (n - 1)) + (r() - .5) * 12, z = mix(-30, H + 30, 1 - i / (n - 1)) + (r() - .5) * 12, y = cy + (i - n / 2) * .9, hh = h + mix(-26, 34, i / n); b += `<path d="M-6 ${a}C${cx * .55} ${a} ${cx * .62} ${y} ${cx} ${y}S${cx * 1.45} ${z} ${W + 6} ${z}" fill="none" stroke="${dark ? c(hh, 88, mix(58, 74, r())) : c(hh, 72, mix(50, 64, r()))}" stroke-width="${1 + r() * 1.6}" opacity="${dark ? .5 + r() * .5 : .4 + r() * .5}"/>` }
    return svg(b) },
  // the logo's blocks, another pattern for each tunnel
  blocks(t, h, dark, id) { const r = chance(t), g = 20; let b = `<rect width="${W}" height="${H}" fill="${dark ? c(h, 34, 11) : c(h, 74, 95)}"/>`
    for (let y = 0; y < 10; y++) for (let x = 0; x < 17; x++) { const d = Math.hypot((x - 8) / 8, (y - 4) / 5), v = r(); if (v > .32 + d * .2) continue; const k = r(); b += `<rect x="${x * g + 1}" y="${y * g - 4}" width="${g - 2.5}" height="${g - 2.5}" rx="4.5" fill="${dark ? c(h + (k - .5) * 34, 72, mix(26, 62, k)) : c(h + (k - .5) * 30, 80, mix(88, 66, k))}"/>` }
    return svg(b) },
}
/** Each kind as often as the others, and a tunnel keeps its own for as long as the page is open. */
const kinds = new Map()
function kindOf(token, open) {
  for (const k of kinds.keys()) if (!open.includes(k)) kinds.delete(k)
  if (!kinds.has(token)) { const all = Object.keys(DRAW), used = (k) => [...kinds.values()].filter((x) => x === k).length, least = Math.min(...all.map(used)), free = all.filter((k) => used(k) === least); kinds.set(token, free[Math.floor(chance(token)() * free.length)]) }
  return kinds.get(token)
}
const HUES = [216, 256, 38, 158, 12] // of --i0 to --i4 in style.css
const night = matchMedia("(prefers-color-scheme: dark)")
const picture = (token, n, open) => { const e = document.createElement("template"); e.innerHTML = DRAW[kindOf(token, open)](token, HUES[n % 5], night.matches, `art-${token}`); return e.content.firstChild }
