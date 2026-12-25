// LinksDO — the one list of a relay: who may open tunnels (links), and which are open now. It lives in this object's
// own SQLite storage, on the account the relay is on. Of a link only a hash is kept: it is shown once, when it is made.

import { DurableObject } from "cloudflare:workers"
import type { Env } from "./types"

/** n: a number of its own, which stays: the page gives a link its colour by it, and a tunnel its kind of picture. */
export interface LinkInfo { id: string; n: number; name: string; created: number; used: number | null }
export interface TunnelInfo { token: string; n: number; url: string; link: string; transport: string; opened: number }

export class LinksDO extends DurableObject<Env> {
  private sql = this.ctx.storage.sql

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS links (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, hash TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, used INTEGER);
      CREATE TABLE IF NOT EXISTS tunnels (token TEXT PRIMARY KEY, link TEXT NOT NULL, url TEXT NOT NULL, transport TEXT NOT NULL, opened INTEGER NOT NULL, n INTEGER NOT NULL)`)
  }

  /** A new link; null when there is one of that name. */
  add(name: string, hash: string): LinkInfo | null {
    if (this.sql.exec("SELECT 1 FROM links WHERE name = ?", name).toArray().length) return null
    const link = { id: crypto.randomUUID(), name, created: Date.now(), used: null }
    const { n } = this.sql.exec("INSERT INTO links (id, name, hash, created) VALUES (?, ?, ?, ?) RETURNING rowid AS n", link.id, name, hash, link.created).one()
    return { ...link, n: n as number }
  }

  /** The id of the link with this hash, which is used now; null: there is none. */
  use(hash: string): string | null {
    const [l] = this.sql.exec("UPDATE links SET used = ? WHERE hash = ? RETURNING id", Date.now(), hash).toArray()
    return l ? (l.id as string) : null
  }

  /** Takes a link away, and ends what was opened with it. False: there was none. */
  async remove(id: string): Promise<boolean> {
    if (!this.sql.exec("DELETE FROM links WHERE id = ? RETURNING id", id).toArray().length) return false
    const open = this.sql.exec("SELECT token FROM tunnels WHERE link = ?", id).toArray()
    await Promise.all(open.map((t) => this.end(t.token as string, "its access link was revoked")))
    return true
  }

  /** A tunnel is open. False: its link was removed meanwhile, so it may not be. */
  opened(token: string, link: string, url: string, transport: string): boolean {
    if (!this.sql.exec("SELECT 1 FROM links WHERE id = ?", link).toArray().length) return false
    const [was] = this.sql.exec("SELECT opened, n FROM tunnels WHERE token = ?", token).toArray()
    const taken = new Set(this.sql.exec("SELECT n FROM tunnels").toArray().map((t) => t.n)); let n = 1; while (taken.has(n)) n++
    this.sql.exec("INSERT OR REPLACE INTO tunnels (token, link, url, transport, opened, n) VALUES (?, ?, ?, ?, ?, ?)", token, link, url, transport, was?.opened ?? Date.now(), was?.n ?? n)
    return true
  }
  closed(token: string): void { this.sql.exec("DELETE FROM tunnels WHERE token = ?", token) }

  /** Ends a tunnel. Its CLI is told why, and doesn't come back by itself. */
  async end(token: string, why = "it was closed by the relay's admin"): Promise<void> {
    this.closed(token)
    await this.env.TUNNEL.get(this.env.TUNNEL.idFromName(token)).end(why).catch(() => {})
  }

  async list(): Promise<{ links: LinkInfo[]; tunnels: TunnelInfo[] }> {
    // a tunnel whose object was restarted (a new version of the relay) couldn't say that it closed: each is asked
    const all = this.sql.exec("SELECT token, n, url, link, transport, opened FROM tunnels ORDER BY opened DESC").toArray() as unknown as TunnelInfo[]
    const open = await Promise.all(all.map((t) => this.env.TUNNEL.get(this.env.TUNNEL.idFromName(t.token)).isOpen().catch(() => true)))
    all.forEach((t, i) => { if (!open[i]) this.closed(t.token) })
    return { links: this.sql.exec("SELECT id, rowid AS n, name, created, used FROM links ORDER BY created").toArray() as unknown as LinkInfo[], tunnels: all.filter((_, i) => open[i]) }
  }
}
