import { mkdir, rename } from "node:fs/promises";
import { join, resolve } from "node:path";
import { discoverDays, fetchDays, mergeEventItems, type CurrentEventItem, type Day } from "./wikipedia";

export const store = resolve(process.env.WIKIMEDIA_STORE_DIR ?? join(import.meta.dir, ".archive"));
export interface Archive {
  id: string;
  days: Day[];
}

function filename(day: Day) {
  return `${day.date}.${day.revision}.json`;
}

async function save(name: string, data: string) {
  const tmp = join(store, `.${crypto.randomUUID()}.tmp`);
  await Bun.write(tmp, data);
  await rename(tmp, join(store, name));
}

export async function loadArchive(id: string): Promise<Archive> {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Invalid archive checkpoint");
  const text = await Bun.file(join(store, `${id}.json`)).text();
  if (Bun.SHA256.hash(text, "hex") !== id) throw new Error("Corrupt archive checkpoint");
  const days: Day[] = JSON.parse(text);
  if (!Array.isArray(days) || !days.length) throw new Error("Empty archive checkpoint");
  for (const [i, day] of days.entries()) {
    if (!/^\d{4}-\d\d-\d\d$/.test(day.date) || !Number.isSafeInteger(day.revision) ||
        (i > 0 && day.date <= days[i - 1]!.date)) throw new Error("Invalid archive day");
  }
  return { id, days };
}

export async function refreshArchive(): Promise<Archive> {
  const days = await discoverDays();
  if (!days.length) throw new Error("Refusing an empty archive");
  await mkdir(store, { recursive: true });
  const missing: Day[] = [];
  for (const day of days) {
    if (!(await Bun.file(join(store, filename(day))).exists())) missing.push(day);
  }
  console.error(`Wikipedia: ${days.length} days, ${missing.length} new or changed revisions`);
  let count = 0;
  for await (const page of fetchDays(missing)) {
    await save(filename(page.day), JSON.stringify(page) + "\n");
    count++;
    if (count % 50 === 0 || count === missing.length) {
      console.error(`Saved ${count}/${missing.length} revisions through ${page.day.date}`);
    }
  }
  const text = JSON.stringify(days) + "\n";
  const id = Bun.SHA256.hash(text, "hex");
  await save(`${id}.json`, text);
  return { id, days };
}

export async function readDay(day: Day): Promise<CurrentEventItem[]> {
  const saved = await Bun.file(join(store, filename(day))).json();
  if (saved.day.date !== day.date || saved.day.revision !== day.revision || !Array.isArray(saved.items)) {
    throw new Error(`Corrupt saved revision for ${day.date}`);
  }
  return saved.items;
}

// Keep the published base alongside its successor until the registry push
// succeeds. A retry can still resolve either manifest after a failed push.
export async function stagingList(base: Archive, target: Archive) {
  const files = new Set<string>();
  for (const { id, days } of [base, target]) {
    if (id) files.add(`${id}.json`);
    for (const day of days) files.add(filename(day));
  }
  await save(".publish", [...files].sort().join("\n") + "\n");
}

// A citation may belong to multiple days. Recompute its complete merged
// document, even when the edit only removed one of its occurrences.
export async function reconcile(base: Day[], target: Day[], read = readDay, refreshAll = false) {
  const old = new Map(base.map(day => [day.date, day.revision]));
  const next = new Map(target.map(day => [day.date, day.revision]));
  const affected = new Set<string>();
  if (base.length) {
    for (const day of base) {
      if (next.get(day.date) === day.revision) continue;
      for (const item of await read(day)) affected.add(item.url);
    }
    for (const day of target) {
      if (old.get(day.date) === day.revision) continue;
      for (const item of await read(day)) affected.add(item.url);
    }
    if (!refreshAll && !affected.size) return { deleted: [], documents: [] };
  }

  const live = new Map<string, CurrentEventItem>();
  for (const day of target) {
    for (const item of await read(day)) {
      if (base.length && !refreshAll && !affected.has(item.url)) continue;
      const prior = live.get(item.url);
      live.set(item.url, prior ? mergeEventItems(prior, item) : item);
    }
  }
  if ((!base.length || refreshAll) && !live.size) throw new Error("No cited events found in the archive");
  const deleted = [...affected].filter(url => !live.has(url)).sort();
  // Map insertion order is first citation day, then source order within the day.
  return { deleted, documents: [...live.values()] };
}
