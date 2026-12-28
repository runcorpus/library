import { Database } from "bun:sqlite";
import { $ } from "bun";
import { placeColumns, predecessor, release, type ChangeBatch } from "./source";

export const placeId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function month(date: string) {
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
}

// A full import anchors the next two monthly windows. Never bridge gaps
// with a one-release changelog, even if the row counts happen to agree.
export function useChangelog(previous: string, reconciled: string, target = release, from = predecessor) {
  return previous === from && month(target) - month(previous) === 1 &&
    reconciled <= previous && month(target) - month(reconciled) < 3;
}

// Store just the change IDs in memory. The worldwide registry spans all
// themes and only locates files. Match IDs in the pinned Places files directly.
export async function monthly(feed: AsyncIterable<ChangeBatch>, before: number, after: number, prefix: string) {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE delta (id TEXT PRIMARY KEY, action INTEGER NOT NULL) WITHOUT ROWID");
  const insert = db.prepare("INSERT INTO delta VALUES (?, ?)");
  let added = 0, changed = 0, removed = 0, skipped = 0;
  const load = db.transaction(({ kind, rows }: ChangeBatch) => {
    for (const { id, columns_changed: columns } of rows) {
      if (typeof id !== "string" || !placeId.test(id)) throw Error("Invalid changelog ID");
      if (kind === "removed") {
        removed++;
        insert.run(id, -1);
      } else if (kind === "added") {
        added++;
        insert.run(id, 1);
      } else {
        if (!Array.isArray(columns) || !columns.length || columns.some(c => typeof c !== "string"))
          throw Error("Missing changed columns for " + id);
        const mapped = columns.some(c => placeColumns.includes(c));
        if (mapped) changed++;
        else skipped++;
        insert.run(id, mapped ? 1 : 0);
      }
    }
  });
  try {
    for await (const batch of feed) load(batch);
    if (before + added - removed !== after || changed + skipped + removed > before)
      throw Error("Changelog does not reconcile with Places counts");
    console.error(JSON.stringify({ added, changed, removed, skipped }));
    let pending = added + changed;
    const take = db.prepare("DELETE FROM delta WHERE id = ? AND action = 1");
    return {
      get pending() { return pending; },
      select: db.transaction((ids: string[]) => ids.map(id => {
        if (!take.run(id).changes) return false;
        pending--;
        return true;
      })),
      *removed() {
        if (pending) throw Error("Missing changed places in release: " + pending);
        for (const { id } of db.query<{ id: string }, []>("SELECT id FROM delta WHERE action = -1 ORDER BY id").iterate())
          yield { op: "delete", url: prefix + id };
      },
      close() { db.close(); },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

// Overture's changelog omits confidence and provenance edits. Reconcile
// periodically using ID and metadata fingerprints from the previous snapshot.
function fingerprint(meta: Record<string, unknown>) {
  return Bun.SHA256.hash(JSON.stringify(meta, Object.keys(meta).sort()), "hex");
}

export async function comparison(sha256: string, expected: number, prefix: string) {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE prior (id TEXT PRIMARY KEY, hash TEXT NOT NULL) WITHOUT ROWID");
  const add = db.prepare("INSERT INTO prior VALUES (?, ?)");
  let cursor = "", count = 0;
  do {
    const args = cursor ? ["--cursor", cursor] : [];
    const page = await $`corpus scan ${sha256} --meta --json --limit 4096 ${args}`.json();
    db.transaction(() => {
      for (const { url, meta } of page.items) {
        if (!url.startsWith(prefix)) throw Error("Unexpected baseline URL " + url);
        add.run(url.slice(prefix.length), fingerprint(meta));
        count++;
      }
    })();
    cursor = page.cursor;
  } while (cursor);
  if (count !== expected) throw Error("Incomplete baseline scan");
  const take = db.prepare<{ hash: string }, [string]>("DELETE FROM prior WHERE id = ? RETURNING hash");
  return {
    changed(id: string, meta: Record<string, unknown>) {
      return take.get(id)?.hash !== fingerprint(meta);
    },
    *removed() {
      for (const { id } of db.query<{ id: string }, []>("SELECT id FROM prior ORDER BY id").iterate())
        yield { op: "delete", url: prefix + id };
    },
    close() { db.close(); },
  };
}
