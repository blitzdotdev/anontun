// What the admin page and the website's deploy page share: icons (relay/page/icons.json) and the logo, a tunnel's arch in blocks.
import { readFileSync } from "node:fs"
const { icons } = JSON.parse(readFileSync(new URL("../relay/page/icons.json", import.meta.url), "utf8"))
export const icon = (n) => { if (!icons[n]) throw new Error(`no icon ${n} in icons.json`); return `<svg class="i" data-icon="${n}" viewBox="0 0 24 24" aria-hidden="true">${icons[n]}</svg>` }
const blocks = [[0, 0], [1, 0], [2, 0], [0, 1], [2, 1]].map(([x, y]) => `<rect x="${x * 9.7}" y="${y * 9.7}" width="8.6" height="8.6" rx="2"/>`).join("")
export const mark = `<svg viewBox="0 0 28 18.3" aria-hidden="true">${blocks}</svg>`
export const favicon = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -4 32 26" fill="#2563d9">${blocks}</svg>`)}`
export const fill = (page) => page.replace("{{mark}}", mark).replace("{{icon}}", favicon).replace(/\{\{icons:([\w,-]+)\}\}/g, (_, l) => l.split(",").map(icon).join("")).replace(/\{\{icon:([\w-]+)\}\}/g, (_, n) => icon(n))
