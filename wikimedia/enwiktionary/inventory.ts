import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { root } from "./entry";

export type Labels = Record<string, string>;
export const directory = join(import.meta.dir, "../../.scratch/enwiktionary");
export const urls = join(directory, "urls");
export const journal = join(directory, "changes");

export async function checksum(path: string) {
  const hash = new Bun.CryptoHasher("sha256");
  for await (const bytes of Bun.file(path).stream()) hash.update(bytes);
  return hash.digest("hex");
}

export async function* lines(path: string) {
  let tail = "";
  const decoder = new TextDecoder("utf8", { fatal: true });
  for await (const chunk of Bun.file(path).stream()) {
    const rows = (tail + decoder.decode(chunk, { stream: true })).split("\n");
    tail = rows.pop()!;
    yield* rows;
  }
  if (tail || decoder.decode()) throw new Error("Incomplete line in Wiktionary file");
}

export function total(labels: Labels) {
  const count = Number(labels["source.live_sections"] ?? labels["source.sections"]);
  if (!Number.isSafeInteger(count) || count < 1) throw new Error("Invalid Wiktionary section count");
  return count;
}

// Cache only URL suffixes. Check both files against the pinned manifest before
// using them. A cold runner can always recover the inventory from corpus scan.
export async function openInventory(base: string, labels: Labels) {
  await mkdir(directory, { recursive: true });
  const expected = total(labels);
  if (labels["source.url_inventory"] && labels["source.url_changes"]
    && await Bun.file(urls).exists() && await Bun.file(journal).exists()
    && await checksum(urls) === labels["source.url_inventory"]
    && await checksum(journal) === labels["source.url_changes"]) {
    return labels["source.url_inventory"];
  }

  const file = Bun.file(urls + ".part").writer();
  let count = 0, cursor: string | null = null;
  try {
    do {
      const args: string[] = cursor ? ["--cursor", cursor] : [];
      const page = await Bun.$`corpus scan ${base} --limit 4096 --json ${args}`.json();
      let chunk = "";
      for (const row of page.items) {
        if (!row.url.startsWith(root) || /[\r\n]/.test(row.url)) throw new Error("Invalid Wiktionary URL");
        chunk += row.url.slice(root.length) + "\n";
        count++;
      }
      file.write(chunk);
      if (page.cursor !== null && (!page.cursor || page.cursor === cursor)) throw new Error("Invalid scan cursor");
      cursor = page.cursor;
    } while (cursor);
  } finally {
    await file.end();
  }
  if (count !== expected) throw new Error(`Expected ${expected} Wiktionary sections, scanned ${count}`);
  await rename(urls + ".part", urls);
  await Bun.write(journal, "");
  return checksum(urls);
}

// Keep hourly cache writes small. The latest operation for each URL supersedes
// earlier operations. Changes to text alone never change the URL inventory.
export async function* inventory() {
  const changes = new Map<string, boolean>();
  for await (const line of lines(journal)) {
    if (!/^[+-].+/.test(line)) throw new Error("Invalid Wiktionary inventory change");
    changes.set(line.slice(1), line[0] === "+");
  }
  for await (const suffix of lines(urls)) {
    if (!changes.has(suffix)) yield suffix;
  }
  for (const [suffix, added] of changes) if (added) yield suffix;
}

export async function previous(keys: Set<string>, expected: number) {
  const old = new Map<string, Set<string>>();
  let count = 0;
  for await (const suffix of inventory()) {
    count++;
    const pos = suffix.indexOf("#");
    const name = pos < 0 ? suffix : suffix.slice(0, pos);
    if (!keys.has(name)) continue;
    let sections = old.get(name);
    if (!sections) old.set(name, sections = new Set());
    sections.add(root + suffix);
  }
  if (count !== expected) throw new Error("Wiktionary inventory count mismatch");
  return old;
}

export async function saveInventory(digest: string, patch: string, count: number) {
  if (patch) await Bun.write(journal, await Bun.file(journal).text() + patch);
  // Bound the cumulative journal without requiring another remote scan.
  if (Bun.file(journal).size > 2_000_000) {
    const file = Bun.file(urls + ".part").writer();
    let n = 0;
    try {
      for await (const suffix of inventory()) {
        file.write(suffix + "\n");
        n++;
      }
    } finally {
      await file.end();
    }
    if (n !== count) throw new Error("Unexpected compacted Wiktionary section count");
    await rename(urls + ".part", urls);
    digest = await checksum(urls);
    await Bun.write(journal, "");
  }
  return { "source.url_inventory": digest, "source.url_changes": await checksum(journal), "source.live_sections": String(count) };
}
