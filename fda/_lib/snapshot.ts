import { cache, context, download, emit, preview, report } from "./common";
import { fingerprint, readInventory, saveInventory } from "./inventory";
import { unlink } from "node:fs/promises";
import { checkArchive } from "./archives";

type Document = {
  url: string;
  meta: Record<string, unknown>;
  body?: { filetype: "txt"; data_type: "text/plain"; data: string };
};
export type Row = Record<string, string>;
export const fda = "https://www.accessdata.fda.gov/scripts/cdrh/cfdocs/";
export function lookup(path: string, field: string, key: string) {
  if (!key?.trim()) throw new Error("Missing " + field);
  return "https://api.fda.gov/" + path + ".json?search=" + encodeURIComponent(field + ':"' + key + '"');
}
export function fields<T extends object>(row: T, keys: (keyof T)[]) {
  return Object.fromEntries(keys.filter((k) => row[k] != null && row[k] !== "").map((k) => [k, row[k]]));
}
export function doc(
  url: string,
  title: string,
  description: string,
  values: Record<string, unknown>,
  text?: string,
): Document {
  return {
    url,
    meta: { ...preview(title, description), ...values },
    body: text?.trim() ? { filetype: "txt", data_type: "text/plain", data: text.trim() } : undefined,
  };
}

export type Release = {
  digest: string;
  bytes: () => Promise<Uint8Array>;
  date?: string;
  count?: number;
  total?: number;
  offset?: number;
};

export type Partition = Required<Release> & {
  url: string;
  previousVersion?: string;
};

export async function input(
  file: string,
  url: string,
  version: string | null = "",
  prepare?: (bytes: Uint8Array, digest: string) => Promise<void>,
) {
  const local = Bun.file(cache + "/" + file);
  // An explicitly supplied cache is an offline input directory for a pinned release.
  if (process.env.FDA_CACHE && await local.exists()) {
    const digest = Bun.SHA256.hash(await local.bytes(), "hex");
    return { digest, bytes: () => local.bytes() };
  }
  const checked = await checkArchive(file, url, version, prepare);
  const digest = checked.digest;
  if (process.env.FDA_CACHE && checked.bytes) await Bun.write(local, checked.bytes);
  if (prepare) checked.bytes = undefined;
  // A validator may come from a dry run newer than the published snapshot.
  // Materialize the ZIP only if reconciliation actually needs its records.
  async function bytes() {
    if (checked.bytes) {
      const data = checked.bytes;
      checked.bytes = undefined;
      return data;
    }
    const data = await download(url);
    console.error("FDA archive downloaded", file, data.length, "bytes for reconciliation");
    if (Bun.SHA256.hash(data, "hex") !== digest) throw new Error("Archive changed during refresh: " + file);
    return data;
  }
  return { digest, bytes, previousVersion: checked.previousVersion };
}

type Export = { export_date: string; total_records: number; partitions: { file: string; records: number }[] };
async function readManifest() {
  return process.env.FDA_MANIFEST
    ? await Bun.file(process.env.FDA_MANIFEST).json()
    : JSON.parse(new TextDecoder().decode(await download("https://api.fda.gov/download.json")));
}

let manifest: ReturnType<typeof readManifest> | undefined;
export async function openFDAParts(endpoint: string, prepare: (part: Partition) => Promise<void>) {
  const [category, name] = endpoint.split("/");
  const release: Export = (await (manifest ??= readManifest())).results[category][name];
  const date = release.export_date;
  const number = (n: number) => String(n).padStart(4, "0");
  const count = release.partitions.length;
  if (!count || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Invalid release for " + endpoint);
  const parts: Partition[] = [];
  let offset = 0;
  for (const [i, { file, records }] of release.partitions.entries()) {
    const filename = category + "-" + name + "-" + number(i + 1) + "-of-" + number(count) + ".json.zip";
    if (file !== "https://download.open.fda.gov/" + endpoint + "/" + filename ||
        !Number.isSafeInteger(records) || records <= 0) throw new Error("Invalid partition " + file);
    const range = { url: file, date, count: records, total: release.total_records, offset };
    // Only commit an HTTP validator after the whole ZIP passes validation.
    // Otherwise retrying a rejected header could turn it into a cache hit.
    const source = await input(filename, file, null, (data, digest) =>
      prepare({ ...range, digest, bytes: async () => data }));
    parts.push({ ...range, ...source });
    offset += records;
  }
  if (offset !== release.total_records) throw new Error("Incomplete release for " + endpoint);
  const digest = Bun.SHA256.hash(JSON.stringify(parts.map(({ digest, count }) => [digest, count])), "hex");
  return { parts, date, digest };
}

export async function openFDA(endpoint: string): Promise<Release> {
  const [category, name] = endpoint.split("/");
  const release: Export = (await (manifest ??= readManifest())).results[category][name];
  const file = category + "-" + name + "-0001-of-0001.json.zip";
  const url = "https://download.open.fda.gov/" + endpoint + "/" + file;
  if (
    release.partitions.length !== 1 ||
    release.partitions[0].file !== url ||
    release.partitions[0].records !== release.total_records ||
    !(release.total_records > 0) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(release.export_date)
  )
    throw new Error("Unexpected release for " + endpoint);
  const source = await input(file, url, release.export_date + "/" + release.total_records);
  return { ...source, date: release.export_date, count: release.total_records };
}

// Stream the publisher's indented JSON array. A layout change must fail the
// import before any operation is emitted, including deletion of previous URLs.
export async function* rows<T = Row>(release: Release): AsyncGenerator<T> {
  const path = cache + "/" + crypto.randomUUID() + ".zip";
  try {
    await Bun.write(path, await release.bytes());
    yield* unzipRows<T>(release, path);
  } finally {
    if (await Bun.file(path).exists()) await unlink(path);
  }
}

async function* unzipRows<T>(release: Release, path: string): AsyncGenerator<T> {
  const proc = Bun.spawn(["unzip", "-p", path], { stdout: "pipe", stderr: "inherit" });
  const decoder = new TextDecoder();
  let buffer = "",
    started = false,
    count = 0;
  try {
    for await (const bytes of proc.stdout) {
      buffer += decoder.decode(bytes, { stream: true });
      if (!started) {
        const marker = '\n  "results": [\n';
        const index = buffer.indexOf(marker);
        if (index === -1) {
          if (buffer.length > 65536) throw new Error("Invalid openFDA header");
          continue;
        }
        const header = JSON.parse(buffer.slice(0, index) + '"results":[]}').meta;
        if (header.last_updated !== release.date || header.results.total !== (release.total ?? release.count) ||
            (release.offset !== undefined &&
             (header.results.skip !== release.offset || header.results.limit !== release.count)))
          throw new Error("Mismatched release");
        buffer = buffer.slice(index + marker.length);
        started = true;
      }
      const chunks = buffer.split("\n    },\n");
      buffer = chunks.pop()!;
      for (const chunk of chunks) {
        count++;
        yield JSON.parse(chunk + "}");
      }
    }
    buffer += decoder.decode();
    if (
      (await proc.exited) !== 0 ||
      !started ||
      !/\n  \]\s*\}\s*$/.test(buffer) ||
      count + 1 !== release.count
    )
      throw new Error("Incomplete openFDA archive");
    yield JSON.parse(buffer.slice(0, buffer.lastIndexOf("\n  ]")));
  } finally {
    if (proc.exitCode === null) proc.kill();
  }
}

type ScheduledSource = {
  key: string;
  prefix: string;
  due: boolean;
  load: () => Promise<Pick<Source, "release" | "documents" | "mayHaveBody">>;
};

type Source = {
  key: string;
  prefix: string;
  release: Pick<Release, "date" | "digest">;
  documents: AsyncIterable<Document>;
  mayHaveBody?: (item: Document) => boolean;
};

type CursorSource = Awaited<ReturnType<typeof context>> & { prefix: string; seed?: boolean };
type Pending = Source & { saved: Map<string, string> };

// A cursor-based source owns its own updates and removals. Only keep
// metadata in memory for the complete exports that actually changed.
async function scan(
  base: string,
  sources: (Source | ScheduledSource)[],
  pending: Pick<Pending, "key" | "saved">[],
  labels: Record<string, string>,
  cursorPrefix?: string,
) {
  const partitions = sources.map(({ key, prefix }) => ({
    key, prefix, count: 0, saved: pending.find(part => part.key === key)?.saved,
  }));
  let cursor = "";
  do {
    const args = cursor ? ["--cursor", cursor] : [];
    const page = await Bun.$`corpus scan ${base} --meta --limit 4096 --json ${args}`.json();
    for (const { url, meta } of page.items) {
      if (cursorPrefix && url.startsWith(cursorPrefix)) continue;
      const part = partitions.find((part) => url.startsWith(part.prefix));
      if (!part) throw new Error("Unrecognized source for " + url);
      part.count++;
      if (!part.saved) continue;
      if (!meta?.title || part.saved.has(url)) throw new Error("Invalid saved document " + url);
      part.saved.set(url, fingerprint(meta));
    }
    cursor = page.cursor;
  } while (cursor);
  for (const { key, count } of partitions) {
    if (count !== Number(labels["source." + key + ".records"] ?? 0))
      throw new Error("Incomplete " + key + " scan");
  }
}

// Only load the affected export inventories on a normal refresh. If a
// cache was lost, recover all three together in one pass over the snapshot.
async function restoreCatalog(state: CursorSource, sources: (Source | ScheduledSource)[], pending: Pending[]) {
  const { base, labels, seed } = state;
  const stored = sources.map(({ key, prefix }) => ({
    key,
    prefix,
    count: Number(labels["source." + key + ".records"] ?? 0),
    expected: labels["source." + key + ".inventory"],
    part: pending.find(part => part.key === key),
  }));
  for (const { key, prefix, count, expected, part } of stored) {
    if (!count || (!part && !seed)) continue;
    const saved = await readInventory(key, prefix, expected, count);
    if (!saved) {
      console.error("Recovering device inventories from snapshot", base);
      const recovered = stored.filter(entry => entry.count).map(entry => ({
        ...entry, saved: new Map<string, string>(),
      }));
      await scan(base, sources, recovered, labels, state.prefix);
      for (const entry of recovered) {
        const digest = await saveInventory(entry.key, entry.saved, entry.expected);
        if (entry.part) entry.part.saved = entry.saved;
        if (seed && !entry.expected)
          await emit({ op: "label", labels: { ["source." + entry.key + ".inventory"]: digest } });
      }
      return;
    }
    if (part) part.saved = saved;
  }
}

// Missing text is a valid prior state. A failed retrieval or missing
// snapshot must still stop the build before a checkpoint advances.
async function previousBody(base: string, url: string) {
  const result = await Bun.$`corpus get-body ${base} ${url}`.quiet().nothrow();
  if (result.exitCode === 0) return result.text().trim();
  const { error } = JSON.parse(result.stderr.toString());
  if (error?.type === "not_found" && error.message === "body was not stored for this URL") return;
  throw new Error("Could not read body for " + url + ": " + error?.message);
}

async function apply(source: Pending, base: string, catalog: boolean) {
  const { documents, prefix, key, saved } = source;
  const seen = new Map<string, string>();
  const changes: Document[] = [];
  let added = 0;
  for await (const item of documents) {
    if (!item.url.startsWith(prefix)) throw new Error("Unexpected URL for " + key + ": " + item.url);
    if (seen.has(item.url)) throw new Error("Duplicate URL " + item.url);
    if (catalog && item.body) throw new Error("Device inventory requires metadata-only records");
    const hash = fingerprint(item.meta);
    seen.set(item.url, hash);
    const prior = saved.get(item.url);
    saved.delete(item.url);
    if (!prior) added++;
    if (prior !== hash) changes.push(item);
    else if (item.body || source.mayHaveBody?.(item)) {
      if ((await previousBody(base, item.url)) !== item.body?.data) changes.push(item);
    }
  }
  if (!seen.size) throw new Error("Empty release");
  console.error(
    JSON.stringify({ source: key, records: seen.size, added, updated: changes.length - added, deleted: saved.size }),
  );
  if (!changes.length && !saved.size) return;
  const inventory = catalog ? await saveInventory(key, seen) : undefined;
  for (const item of changes) await emit(item);
  for (const url of saved.keys()) await emit({ op: "delete", url });
  return { records: seen.size, inventory };
}

// Only complete and validated exports can remove URLs. Keep their record
// count separate from any device listings managed by the AccessGUDID cursor.
export async function reconcileSources(sources: (Source | ScheduledSource)[], cursor?: CursorSource) {
  const { base, labels } = cursor ?? await context();
  const countKey = cursor ? "source.catalog.records" : "source.records";
  const pending: Pending[] = [];
  let total = 0;
  for (const part of sources) {
    const { key, prefix } = part;
    const label = "source." + key;
    const count = Number(labels[label + ".records"] ?? 0);
    const date = labels[label + ".snapshot"];
    const digest = labels[label + ".sha256"];
    if (!Number.isSafeInteger(count) || count < 0 || Boolean(count) !== Boolean(digest))
      throw new Error("Invalid saved release for " + key);
    total += count;
    if (cursor?.seed) {
      if (!count) throw new Error("Incomplete device snapshot for " + key);
      continue;
    }
    // A first build or an upgrade from an identifier-only tag loads every
    // missing source, even when the normal schedule checks just one feed.
    if ("load" in part && !part.due && count) continue;
    const { release, documents, mayHaveBody } = "load" in part ? await part.load() : part;
    if (count && release.date && (!date || date > release.date))
      throw new Error("Older or unrecognized release for " + key);
    if (digest !== release.digest) pending.push({ key, prefix, saved: new Map(), release, documents, mayHaveBody });
  }
  if (base && total !== Number(labels[countKey] ?? (cursor ? 0 : NaN)))
    throw new Error("Inconsistent source counts");
  if (base && total && (pending.length || cursor?.seed)) {
    if (cursor) await restoreCatalog(cursor, sources, pending);
    else await scan(base, sources, pending, labels);
  }

  // A completed partition is a safe resume point. Replaying an unchanged
  // archive skips its mapping and emits no mutations or checkpoint labels.
  for (const part of pending) {
    const { key, release, saved } = part;
    const prefix = "source." + key;
    const size = saved.size;
    const change = await apply(part, base, !!cursor);
    if (!change) continue;
    const { records, inventory } = change;
    total += records - size;
    const update: Record<string, string> = {
      [countKey]: String(total),
      [prefix + ".records"]: String(records),
      [prefix + ".sha256"]: release.digest,
    };
    if (inventory) update[prefix + ".inventory"] = inventory;
    if (release.date) update[prefix + ".snapshot"] = release.date;
    if (key === "drugsfda" && release.date) update["source.date"] = release.date;
    await emit({ op: "label", labels: update });
    if (part !== pending.at(-1)) await emit({ op: "flush" });
  }
  report();
}
