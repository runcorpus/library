import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Part } from "./release";

// The dumps contain interleaved runs of keys. An on-disk index ordered by
// key rewrites scattered pages for every batch. Append facts in dump order
// and keep only the row addresses in RAM, four bytes per numeric catalog ID.
const sections = ["/authors/", "/works/", "/books/"];
const stride = 1_000_000_000;
class Addresses {
  private pages = new Map<number, Uint32Array>();
  private other = new Map<string, number>();

  access(key: string, row?: number) {
    const match = /^\/(authors|works|books)\/OL([1-9]\d{0,8})([AWM])$/.exec(key);
    const section = match ? "AWM".indexOf(match[3]) : -1;
    if (!match || !key.startsWith(sections[section])) {
      if (row) this.other.set(key, row);
      return this.other.get(key);
    }
    const address = section * stride + Number(match[2]);
    const block = address >>> 16;
    let page = this.pages.get(block);
    if (!page && row) {
      page = new Uint32Array(65536);
      this.pages.set(block, page);
    }
    if (row) page![address & 65535] = row;
    return page?.[address & 65535];
  }
}

// Store only change fingerprints, redirect targets and the facts needed by
// later files. Never put the dump JSON or emitted documents in this database.
export class Catalog {
  db: Database;
  private addresses = new Addresses();
  constructor(dir: string, identity: string) {
    mkdirSync(dir, { recursive: true });
    this.db = new Database(join(dir, "catalog.sqlite"));
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=NORMAL;
      PRAGMA cache_size=-524288;
      CREATE TABLE IF NOT EXISTS state(identity TEXT PRIMARY KEY, complete INTEGER);
      CREATE TABLE IF NOT EXISTS offsets(part TEXT PRIMARY KEY, n INTEGER);
      CREATE TABLE IF NOT EXISTS entries(
        row INTEGER PRIMARY KEY, key TEXT, digest BLOB, facts TEXT
      );
      CREATE TABLE IF NOT EXISTS redirects(key TEXT PRIMARY KEY, target TEXT) WITHOUT ROWID;
    `);
    const info = this.db.query("SELECT identity FROM state").get() as { identity: string } | null;
    if (!info) this.db.run("INSERT INTO state VALUES (?,0)", [identity]);
    else if (info.identity !== identity) throw Error("Different dump or mapping in " + dir);
    for (const { key, row } of this.db.query<{ key: string; row: number }, []>(
        "SELECT key, row FROM entries").iterate()) this.addresses.access(key, row);
  }

  get complete() {
    return (this.db.query("SELECT complete FROM state").get() as { complete: number }).complete;
  }

  offset(part: Part) {
    return this.db.query<{ n: number }, [string]>("SELECT n FROM offsets WHERE part=?").get(part)?.n ?? 0;
  }

  save(part: Part, rows: number) {
    this.db.run("INSERT OR REPLACE INTO offsets VALUES (?,?)", [part, rows]);
  }

  finish(count: number) {
    this.db.run("UPDATE state SET complete = max(complete, ?)", [count]);
  }

  redirect(key: string, target: string) {
    if (!this.db.query("INSERT OR IGNORE INTO redirects VALUES (?,?)").run(key, target).changes &&
        this.target(key) !== target) throw Error("Conflicting redirects for " + key);
  }

  private target(key: string) {
    return this.db.query<{ target: string }, [string]>("SELECT target FROM redirects WHERE key=?").get(key)?.target;
  }

  resolve(key: string) {
    let next = this.target(key);
    if (!next) return key;
    const seen = new Set([key]);
    while (next) {
      if (seen.has(next)) return key; // unresolved cycle, never invent a target
      seen.add(next);
      key = next;
      next = this.target(key);
    }
    return key;
  }

  facts(key: string) {
    const id = this.addresses.access(key);
    if (!id) return;
    const row = this.db.query<{ facts: string }, [number]>("SELECT facts FROM entries WHERE row=?").get(id);
    return row?.facts ? JSON.parse(row.facts) as Facts : undefined;
  }

  // A committed cache can run ahead of the daemon. Replay the same line,
  // coalesce identical duplicates elsewhere and reject conflicting revisions.
  record(key: string, line: number, digest: Uint8Array, facts?: Facts) {
    const section = sections.findIndex(prefix => key.startsWith(prefix));
    if (line >= stride || section < 0) throw Error("Unexpected dump address for " + key);
    const row = section * stride + line;
    const old = this.addresses.access(key);
    if (old) {
      if (this.changed(key, digest)) throw Error("Conflicting records for " + key);
      return row === old;
    }
    this.db.query("INSERT INTO entries VALUES (?,?,?,?)")
      .run(row, key, digest, facts ? JSON.stringify(facts) : null);
    this.addresses.access(key, row);
    return true;
  }

  changed(key: string, digest: Uint8Array) {
    const row = this.addresses.access(key);
    return !row || !this.db.query("SELECT 1 FROM entries WHERE row=? AND digest=?").get(row, digest);
  }

  *removed(previous: Catalog, part: Exclude<Part, "redirects">) {
    const start = { authors: 0, works: stride, editions: 2 * stride }[part];
    for (const { key } of previous.db.query<{ key: string }, [number, number]>(
      "SELECT key FROM entries WHERE row > ? AND row < ? ORDER BY row").iterate(start, start + stride))
      if (!this.addresses.access(key)) yield key;
  }
}

export type Facts = { name?: string; aliases?: string[]; title?: string; authors?: string[] };
