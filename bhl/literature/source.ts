import { decodeXML } from "entities";

export const bucket = "https://bhl-open-data.s3.us-east-2.amazonaws.com";
export type Entry = { key: string; size: number; etag: string; modified: string };

class Permanent extends Error {}

// Bound requests across all prefetched volumes, including retries.
let available = 128;
const waiting: (() => void)[] = [];
async function read(url: string, entry?: Entry) {
  if (available) available--;
  else await new Promise<void>(resolve => waiting.push(resolve));
  try {
    return await transfer(url, entry);
  } finally {
    if (waiting.length) waiting.shift()!();
    else available++;
  }
}

// Retry the whole read, including a connection lost after the headers.
async function transfer(url: string, entry?: Entry) {
  for (let attempt = 0; ; attempt++) {
    let delay = 500 * 2 ** attempt;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 90_000);
    try {
      const response = await fetch(url, {
        headers: entry ? { "If-Match": '"' + entry.etag + '"' } : {},
        signal: controller.signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        const message = "HTTP " + response.status + " for " + url.split("?")[0];
        if (response.status < 500 && ![408, 429].includes(response.status)) throw new Permanent(message);
        delay = Math.max(delay, Number(response.headers.get("Retry-After")) * 1000 || 0);
        throw Error(message);
      }
      const bytes = await response.bytes();
      if (entry && (bytes.length !== entry.size || response.headers.get("etag") !== '"' + entry.etag + '"'))
        throw Error("Incomplete or changed " + entry.key);
      if (entry && !entry.etag.includes("-") && Bun.MD5.hash(bytes, "hex") !== entry.etag)
        throw Error("Checksum mismatch for " + entry.key);
      return bytes;
    } catch (error) {
      if (attempt === 5 || error instanceof Permanent) throw error;
      await Bun.sleep(delay + Math.random() * 250);
    } finally {
      clearTimeout(timeout);
    }
  }
}

function field(xml: string, name: string) {
  const value = xml.split("<" + name + ">")[1]?.split("</" + name + ">")[0];
  if (value === undefined) throw Error("Missing S3 field " + name);
  return decodeXML(value);
}

export async function list(prefix: string) {
  const query = new URLSearchParams({ "list-type": "2", prefix });
  const files: Entry[] = [];
  for (;;) {
    const xml = new TextDecoder("utf-8", { fatal: true }).decode(await read(bucket + "/?" + query));
    const entries = xml.split("<Contents>").slice(1);
    if (!xml.includes("</ListBucketResult>") || entries.length !== Number(field(xml, "KeyCount")))
      throw Error("Incomplete listing for " + prefix);
    for (const row of entries) {
      const key = field(row, "Key");
      const size = Number(field(row, "Size"));
      const etag = field(row, "ETag").replaceAll('"', "");
      const modified = field(row, "LastModified");
      if (!key.startsWith(prefix) || key <= (files.at(-1)?.key ?? "") || !Number.isSafeInteger(size)
        || size < 0 || !/^[a-f0-9]{32}(-\d+)?$/.test(etag) || !Number.isFinite(Date.parse(modified)))
        throw Error("Invalid S3 listing for " + key);
      files.push({ key, size, etag, modified });
    }
    if (field(xml, "IsTruncated") === "false") return files;
    query.set("continuation-token", field(xml, "NextContinuationToken"));
  }
}

export function ownerName(owner: number) {
  return (owner > 0 ? "item-" : "part-") + String(Math.abs(owner)).padStart(6, "0");
}

export function inventory(owner: number, entries: Entry[], expected = new Map<number, number | null>()) {
  const name = ownerName(owner);
  const prefix = "ocr/" + name + "/";
  const pages = new Map<number, Entry & { sequence: number }>();
  let whole: Entry | undefined, duplicates = 0;
  for (const entry of entries) {
    if (entry.key === prefix && !entry.size) continue;
    if (entry.key === prefix + name + ".txt") {
      whole = entry;
      continue;
    }
    const match = entry.key.slice((prefix + name).length).match(/^-(\d+)-(\d+)\.txt$/);
    if (!entry.key.startsWith(prefix + name) || !match) throw Error("Unknown OCR file " + entry.key);
    const id = Number(match[1]), sequence = Number(match[2]);
    if (!id) throw Error("Invalid OCR page " + entry.key);
    // Older zero-based objects can coexist with revised sequence numbers.
    // Prefer the catalog sequence, then the most recent object for that ID.
    const prior = pages.get(id);
    if (prior) {
      duplicates++;
      const seq = expected.get(id);
      const previousMatches = prior.sequence === seq, currentMatches = sequence === seq;
      if (previousMatches !== currentMatches ? previousMatches : prior.modified >= entry.modified) continue;
    }
    pages.set(id, { ...entry, sequence });
  }
  return { pages, whole, duplicates };
}

// Combined files sometimes follow PageID order instead of scan order. Accept
// a segment only by matching its bytes to an individual page's S3 checksum.
export function verifiedSegments(data: string, wanted: Set<string>) {
  const byHash = new Map<string, string>();
  for (const segment of data.split("\r\n")) {
    for (const text of [segment, segment.replaceAll("\n", "\r\n")]) {
      const digest = Bun.MD5.hash(text, "hex");
      if (wanted.has(digest)) byHash.set(digest, text);
    }
  }
  return byHash;
}

export async function texts(entries: ReturnType<typeof inventory>, ids: number[]) {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const { pages, whole } = entries;
  const wanted = new Set(ids.map(id => pages.get(id)?.etag ?? ""));
  let bytes = 0, individual = 0;
  async function get(entry: Entry) {
    const data = await read(bucket + "/" + entry.key, entry);
    bytes += data.length;
    return decoder.decode(data);
  }
  // Older concatenations lack page delimiters. Skip those downloads and
  // read the per-page objects directly.
  const segments = whole && whole.modified >= "2026-03" && ids.length > 1
    ? verifiedSegments(await get(whole), wanted)
    : new Map<string, string>();
  const result = new Map<number, string>();
  // A few common empty pages and the upstream missing-text sentinel repeat
  // across many volumes. The same checksum test applies to these as above.
  for (const value of ["", "\n", "\r\n", "Text unavailable for this page."])
    segments.set(Bun.MD5.hash(value, "hex"), value);
  let next = 0;
  async function worker() {
    while (next < ids.length) {
      const id = ids[next++];
      const entry = pages.get(id);
      if (!entry) continue;
      let text = segments.get(entry.etag);
      if (text === undefined) {
        text = await get(entry);
        individual++;
      }
      result.set(id, text);
    }
  }
  await Promise.all(Array.from({ length: Math.min(32, ids.length) }, worker));
  return { result, bytes, individual };
}
