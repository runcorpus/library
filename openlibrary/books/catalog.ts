import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Part } from "./release";

// Store only change fingerprints, redirect targets and the facts needed by
// later files. Never put the dump JSON or emitted documents in this database.
export class Catalog {
  db: Database;
  constructor(dir: string, identity: string) {
    mkdirSync(dir, { recursive: true });
    this.db = new Database(join(dir, "joins.sqlite"));
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=NORMAL;
      PRAGMA cache_size=-524288;
      CREATE TABLE IF NOT EXISTS state(identity TEXT PRIMARY KEY, complete INTEGER);
      CREATE TABLE IF NOT EXISTS offsets(part TEXT PRIMARY KEY, n INTEGER);
      CREATE TABLE IF NOT EXISTS entries(
        key TEXT PRIMARY KEY, line INTEGER NOT NULL, digest BLOB, facts TEXT
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS redirects(key TEXT PRIMARY KEY, target TEXT) WITHOUT ROWID;
    `);
    const info = this.db.query("SELECT identity FROM state").get() as { identity: string } | null;
    if (!info) this.db.run("INSERT INTO state VALUES (?,0)", [identity]);
    else if (info.identity !== identity) throw Error("Different dump or mapping in " + dir);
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
    const row = this.db.query<{ facts: string }, [string]>("SELECT facts FROM entries WHERE key=?").get(key);
    return row?.facts ? JSON.parse(row.facts) as Facts : undefined;
  }

  // A committed cache can run ahead of the daemon. Replay the same line,
  // coalesce identical duplicates elsewhere and reject conflicting revisions.
  record(key: string, line: number, digest: Uint8Array, facts?: Facts) {
    if (this.db.query("INSERT OR IGNORE INTO entries VALUES (?,?,?,?)")
        .run(key, line, digest, facts ? JSON.stringify(facts) : null).changes) return true;
    const old = this.db.query<{ line: number }, [string, Uint8Array]>(
      "SELECT line FROM entries WHERE key=? AND digest=?").get(key, digest);
    if (!old) throw Error("Conflicting records for " + key);
    return old.line === line;
  }

  changed(key: string, digest: Uint8Array) {
    return !this.db.query("SELECT 1 FROM entries WHERE key=? AND digest=?").get(key, digest);
  }

  *removed(previous: Catalog, part: Exclude<Part, "redirects">) {
    const prefix = part === "editions" ? "/books/" : "/" + part + "/";
    const exists = this.db.query("SELECT 1 FROM entries WHERE key=?");
    for (const { key } of previous.db.query<{ key: string }, [string]>(
      "SELECT key FROM entries WHERE key GLOB ? ORDER BY key").iterate(prefix + "*"))
      if (!exists.get(key)) yield key;
  }
}

export type Facts = { name?: string; aliases?: string[]; title?: string; authors?: string[] };
