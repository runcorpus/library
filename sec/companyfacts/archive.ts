import { fromBufferPromise, type Entry } from "yauzl";
import { inflateRawSync, crc32 } from "node:zlib";
import { join } from "node:path";

// The submissions ZIP has over a million members. Index only the issuer
// profiles we need and inflate one issuer at a time.
export async function archive(path: string, wanted?: Set<string>) {
  const bytes = Buffer.from(Bun.mmap(path).buffer);
  const zip = await fromBufferPromise(bytes, { autoClose: false });
  const entries = new Map<string, Entry>();
  for await (const entry of zip.eachEntry()) {
    const cik = /^CIK(\d{10})\.json$/.exec(entry.fileName)?.[1];
    if (wanted && (!cik || !wanted.has(cik))) continue;
    if (!cik || entries.has(cik)) throw Error("Unexpected ZIP member: " + entry.fileName);
    entries.set(cik, entry);
  }
  if (!entries.size) throw Error("Empty archive: " + path);
  return {
    sha256: Bun.SHA256.hash(bytes, "hex"),
    entries,
    async read(cik: string) {
      const entry = entries.get(cik);
      if (!entry) return;
      const { fileDataStart } = await zip.readLocalFileHeaderPromise(entry, { minimal: true });
      const raw = bytes.subarray(fileDataStart, fileDataStart + entry.compressedSize);
      const data = entry.compressionMethod === 0 ? raw : inflateRawSync(raw);
      if (data.length !== entry.uncompressedSize || crc32(data) !== entry.crc32) throw Error("Invalid ZIP member: " + entry.fileName);
      return data.toString("utf8");
    },
  };
}

export async function sources(directory: string) {
  const facts = await archive(join(directory, "companyfacts.zip"));
  const submissions = await archive(join(directory, "submissions.zip"), new Set(facts.entries.keys()));
  return { facts, submissions };
}
