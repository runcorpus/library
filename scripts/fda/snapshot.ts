import { cache, context, download, emit, preview, report } from "./common";
import { rename } from "node:fs/promises";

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

type Release = { path: string; digest: string; date?: string; count?: number };
export async function input(file: string, url: string) {
  const path = cache + "/" + file;
  const source = Bun.file(path);
  // An explicitly supplied cache is an offline input directory for a pinned release.
  if (!process.env.FDA_CACHE || !(await source.exists())) {
    const bytes = await download(url);
    const tmp = path + "." + crypto.randomUUID();
    await Bun.write(tmp, bytes);
    await rename(tmp, path);
  }
  return { path, digest: Bun.SHA256.hash(await Bun.file(path).bytes(), "hex") };
}

type Export = { export_date: string; total_records: number; partitions: { file: string; records: number }[] };
export async function openFDA(endpoint: string): Promise<Release> {
  const [category, name] = endpoint.split("/");
  const manifest = process.env.FDA_MANIFEST
    ? await Bun.file(process.env.FDA_MANIFEST).json()
    : JSON.parse(new TextDecoder().decode(await download("https://api.fda.gov/download.json")));
  const release: Export = manifest.results[category][name];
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
  return { ...(await input(file, url)), date: release.export_date, count: release.total_records };
}

// Stream the publisher's indented JSON array. A layout change must fail the
// import before any operation is emitted, including deletion of previous URLs.
export async function* rows<T = Row>(release: Release): AsyncGenerator<T> {
  const proc = Bun.spawn(["unzip", "-p", release.path], { stdout: "pipe", stderr: "inherit" });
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
        if (header.last_updated !== release.date || header.results.total !== release.count)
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

export async function reconcile(release: Release, documents: AsyncIterable<Document>) {
  const { base, labels } = await context();
  if (base && release.date && (!labels["source.snapshot"] || labels["source.snapshot"] > release.date))
    throw new Error("Older or unrecognized baseline");
  const previous = new Map<string, unknown>();
  if (base) {
    let cursor = "";
    do {
      const args = cursor ? ["--cursor", cursor] : [];
      const page = await Bun.$`corpus scan ${base} --meta --limit 4096 --json ${args}`.json();
      for (const { url, meta } of page.items) {
        if (!meta?.title || previous.has(url)) throw new Error("Invalid saved document " + url);
        previous.set(url, meta);
      }
      cursor = page.cursor;
    } while (cursor);
    if (previous.size !== Number(labels["source.records"])) throw new Error("Incomplete scan");
  }
  const seen = new Set<string>();
  const changes: Document[] = [];
  let added = 0;
  for await (const item of documents) {
    if (seen.has(item.url)) throw new Error("Duplicate URL " + item.url);
    seen.add(item.url);
    const saved = previous.get(item.url);
    previous.delete(item.url);
    if (!saved) added++;
    if (!Bun.deepEquals(saved, JSON.parse(JSON.stringify(item.meta)))) changes.push(item);
    else if (item.body && release.digest !== labels["source.sha256"]) {
      const old = await Bun.$`corpus get-body ${base} ${item.url}`.text();
      if (old.trim() !== item.body.data) changes.push(item);
    }
  }
  if (!seen.size) throw new Error("Empty release");
  report();
  console.error(
    JSON.stringify({ records: seen.size, added, updated: changes.length - added, deleted: previous.size }),
  );
  if (!changes.length && !previous.size) return;
  for (const item of changes) await emit(item);
  for (const url of previous.keys()) await emit({ op: "delete", url });
  await emit({
    op: "label",
    labels: {
      "source.snapshot": release.date,
      "source.sha256": release.digest,
      "source.records": String(seen.size),
    },
  });
}
