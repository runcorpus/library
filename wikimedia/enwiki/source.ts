import { createWriteStream } from "node:fs";
import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

export type Archive = { name: string; sha256: string; first: number; last: number };

export function parseManifest(text: string, date: string): Archive[] {
  const files = text.trim().split(/\r?\n/).map(line => {
    const match = /^([a-f0-9]{64}) +\*?(enwiki-(\d{4}-\d\d-\d\d)-p(\d+)p(\d+)\.xml\.bz2)$/.exec(line);
    if (!match || match[3] !== date) throw new Error(`Invalid enwiki checksum entry: ${line}`);
    const [, sha256, name, , from, to] = match;
    const first = Number(from);
    const last = Number(to);
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || first > last) {
      throw new Error(`Invalid page range: ${name}`);
    }
    return { name, sha256, first, last };
  });
  // SHA256SUMS is sorted by filename. Page IDs can have gaps but never overlap.
  files.sort((a, b) => a.first - b.first);
  for (let i = 1; i < files.length; i++) {
    if (files[i].first <= files[i - 1].last) throw new Error(`Overlapping ranges: ${files[i].name}`);
  }
  return files;
}

export async function download(url: string, path: string, signal: AbortSignal) {
  console.error(`Downloading ${url}`);
  const partial = Bun.file(path);
  const offset = /\.(bz2|gz)\.part$/.test(path) && await partial.exists() ? partial.size : 0;
  const response = await fetch(url, {
    headers: { "User-Agent": "CorpusLibrary/1.0 (+https://github.com/runcorpus/library)",
      ...(offset && { Range: "bytes=" + offset + "-" }) },
    signal,
  });
  // An interrupted request may have written the entire file before verification.
  // A complete partial still has to pass the archive checksum below.
  if (offset && response.status === 416 && response.headers.get("content-range") === "bytes */" + offset) {
    await response.body?.cancel();
    return;
  }
  const resumed = offset > 0 && response.status === 206 &&
    response.headers.get("content-range")?.startsWith("bytes " + offset + "-");
  if ((!resumed && response.status !== 200) || !response.body) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  if (resumed) console.error("Continuing download from byte", offset);
  await pipeline(response.body, createWriteStream(path, { flags: resumed ? "a" : "w" }), { signal });
}

function exportUrl(date: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])-01$/.test(date)) throw new Error("Set WIKI_SNAPSHOT to YYYY-MM-01");
  return `https://dumps.wikimedia.org/other/mediawiki_content_current/enwiki/${date}/xml/bzip2/`;
}

const parser = "enwiki/4";

export function completedBaseline(labels: Record<string, string>, date: string) {
  // Sealed enwiki/3 and workspace enwiki/4 snapshots support incremental changes.
  // An in-progress dump must always match the full mapping, including previews.
  const profile = labels["source.parser"];
  if (labels["source.complete"] !== "true" || labels["source.snapshot"] !== date
    || (profile !== parser && profile !== "enwiki/3") || labels["source.url"] !== exportUrl(date)
    || !/^[a-f0-9]{64}$/.test(labels["source.manifest"])
    || !/^[1-9]\d*$/.test(labels["source.cursor"])) {
    throw new Error("Expected a completed English Wikipedia dump with the same release and parser. Rebuild without --resume.");
  }
  return `${date}T00:00:00Z`;
}

export async function openExport(date: string, saved?: Record<string, string>,
                                 cache = join(import.meta.dir, ".corpus", "cache")) {
  const url = exportUrl(date);
  const expectedManifest = saved?.["source.manifest"];
  if (saved && (saved["source.snapshot"] !== date || saved["source.url"] !== url ||
    saved["source.parser"] !== parser || !/^[a-f0-9]{64}$/.test(expectedManifest ?? ""))) {
    throw new Error("Checkpoint does not match this English Wikipedia export. Start a fresh build.");
  }
  const dir = join(cache, date);
  await mkdir(dir, { recursive: true });
  const manifest = join(dir, "SHA256SUMS");
  // Only a checkpoint can vouch for a local file list. Even a prefix of
  // SHA256SUMS can look like a valid export with every archive verified.
  const local = Bun.file(manifest);
  const cached = expectedManifest && await local.exists() ? await local.text() : "";
  const reuse = cached && Bun.SHA256.hash(cached, "hex") === expectedManifest;
  if (!reuse) await download(url + "SHA256SUMS", manifest + ".part", AbortSignal.timeout(60_000));
  const text = reuse ? cached : await Bun.file(manifest + ".part").text();
  const digest = Bun.SHA256.hash(text, "hex");
  if (expectedManifest && digest !== expectedManifest) {
    throw new Error("Wikimedia manifest differs from the saved checkpoint");
  }
  const archives = parseManifest(text, date);
  if (!reuse) await rename(manifest + ".part", manifest);

  async function prepare(archive: Archive, signal: AbortSignal) {
    const path = join(dir, archive.name);
    const cached = await Bun.file(path).exists();
    const input = cached ? path : path + ".part";
    if (!cached) await download(url + archive.name, input, signal);
    const hash = new Bun.CryptoHasher("sha256");
    for await (const chunk of Bun.file(input).stream()) {
      signal.throwIfAborted();
      hash.update(chunk);
    }
    if (hash.digest("hex") !== archive.sha256) throw new Error(`SHA-256 mismatch: ${input}`);
    if (!cached) await rename(input, path);
    return path;
  }

  const identity = {
    "source.snapshot": date,
    "source.url": url,
    "source.manifest": digest,
    "source.parser": parser,
  };
  return { archives, identity, prepare };
}

export function resumeIndex(saved: Record<string, string>, identity: Record<string, string>, total: number) {
  const cursor = Number(saved["source.cursor"]);
  if (Object.entries(identity).some(([key, value]) => saved[key] !== value)
    || !Number.isSafeInteger(cursor) || cursor < 0 || cursor > total
    || String(cursor) !== saved["source.cursor"] || saved["source.complete"] !== String(cursor === total)) {
    throw new Error("Checkpoint does not match this English Wikipedia export. Start a fresh build.");
  }
  return cursor;
}
