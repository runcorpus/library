import { rename } from "node:fs/promises";
import { join } from "node:path";
import { type Current, current, discover, position, replace } from "./changes";
import { key, root } from "./entry";
import { checksum, directory, lines, openInventory, previous, saveInventory, total, type Labels } from "./inventory";
import { monthly } from "./monthly";

// Resolve every changed title before the build. A failed API batch must never
// look like a deletion or advance the cursor. Pin the plan to one base and
// hash the exact bytes consumed by STREAM.
export async function prepare(base: string, labels: Labels, update: Labels, digest: string,
                              titles: Set<string>, revisions: AsyncIterable<Current>) {
  const pending = new Set([...titles].map(key));
  if (pending.size !== titles.size) throw new Error("Ambiguous Wiktionary titles");
  let count = total(labels);
  const prior = await previous(pending, count);
  const path = join(directory, "window.part");
  const file = Bun.file(path).writer();
  let patch = "", added = 0, removed = 0, written = 0;
  try {
    file.write(JSON.stringify({ base, from: position(labels).from }) + "\n");
    for await (const { title, page } of revisions) {
      const id = key(title);
      if (!pending.delete(id) || (page && page.title !== title)) throw new Error("Unexpected revision for " + title);
      const old = prior.get(id) ?? new Set<string>();
      for (const op of replace(old, page)) {
        const suffix = op.url.slice(root.length);
        if ("op" in op) {
          patch += "-" + suffix + "\n";
          removed++;
        } else {
          if (!old.has(op.url)) {
            patch += "+" + suffix + "\n";
            added++;
          }
          written++;
        }
        file.write(JSON.stringify(op) + "\n");
      }
    }
    if (pending.size) throw new Error(`Missing responses for ${pending.size} Wiktionary titles`);
    count += added - removed;
    const inventory = await saveInventory(digest, patch, count);
    file.write(JSON.stringify({ op: "label", labels: { ...update, ...inventory } }) + "\n");
  } finally {
    await file.end();
  }
  console.error(`Wiktionary: ${titles.size} titles, ${written} sections (${added} new), ${removed} deletions, ${count} live`);
  const result = join(directory, (await checksum(path)) + ".ndjson");
  await rename(path, result);
  return result;
}

export async function* apply(path: string, base: string, labels: Labels) {
  if (path !== join(directory, (await checksum(path)) + ".ndjson")) throw new Error("Damaged Wiktionary plan");
  const { from } = position(labels);
  let header = false, complete = false;
  for await (const line of lines(path)) {
    const row = JSON.parse(line);
    if (!header) {
      if (row.base !== base || row.from !== from) throw new Error("Wiktionary plan does not match the saved snapshot");
      header = true;
      continue;
    }
    if (complete) throw new Error("Unexpected operation after Wiktionary checkpoint");
    if (row.op === "label") {
      const next = position({ ...labels, ...row.labels });
      if (next.from < from || (next.from === from && !row.labels["source.reconciled_snapshot"])) {
        throw new Error("Wiktionary cursor did not advance");
      }
      complete = true;
    } else if (!row.url?.startsWith(root) || (row.op && row.op !== "delete")) {
      throw new Error("Invalid Wiktionary plan operation");
    }
    yield row;
  }
  if (!complete) throw new Error("Missing Wiktionary checkpoint");
}

if (import.meta.main) {
  const base = Bun.argv[2];
  if (!/^[a-f0-9]{64}$/.test(base)) throw new Error("Expected a pinned Wiktionary digest");
  const manifest = await Bun.stdin.text();
  if (Bun.SHA256.hash(manifest, "hex") !== base) throw new Error("Wiktionary manifest mismatch");
  const { labels } = JSON.parse(manifest);
  const { from } = position(labels);
  const reconcile = process.env.WIKTIONARY_RECONCILE === "true";
  // Skip the inventory scan entirely when no new window is available.
  const compare = reconcile ? await monthly(labels, from) : undefined;
  const changes = reconcile ? undefined : await discover(labels);
  if (compare || changes) {
    const digest = await openInventory(base, labels);
    const { titles, labels: update } = compare ? await compare() : changes!;
    console.log(await prepare(base, labels, update, digest, titles, current([...titles].sort())));
  }
}
