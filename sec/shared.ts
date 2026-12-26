import { rename } from "node:fs/promises";
import { crc32, inflateRawSync } from "node:zlib";
import { $ } from "bun";

export const directory = process.env.SEC_ARCHIVES || ".corpus";

// Only reuse a response if the local bytes still match its saved validator.
export async function download(path: string, file: string, conditional = false) {
  const tmp = file + ".part";
  const url = "https://www.sec.gov/Archives/edgar/" + path;
  const options = ["-fsS", "--retry", "4", "--retry-all-errors", "--connect-timeout", "30", "--max-time", "1200",
    "-A", "Corpus Sys hello@runcorpus.com"];
  const saved = Bun.file(file + ".validator");
  const etag = (headers: string) => /^etag:[ \t]*(.+)$/im.exec(headers)?.[1].trim();
  // SEC can return 200 and the full archive even with If-None-Match.
  if (conditional && await saved.exists() && await Bun.file(file).exists()) {
    const previous = await saved.json();
    if (previous.etag && previous.sha256 === Bun.SHA256.hash(await Bun.file(file).bytes(), "hex") &&
        previous.etag === etag(await $`curl ${options} -I ${url}`.text())) return;
  }
  const headers = await $`curl ${options} -D - -o ${tmp} ${url}`.text();
  if (!/^HTTP\/\S+ 200\b/m.test(headers) || !Bun.file(tmp).size) throw Error("Incomplete download: " + path);
  await rename(tmp, file);
  if (conditional)
    await Bun.write(saved, JSON.stringify({ etag: etag(headers), sha256: Bun.SHA256.hash(await Bun.file(file).bytes(), "hex") }));
}

// Both collections read ZIP members directly from a mapped SEC bulk archive.
type Member = { fileName: string; compressedSize: number; compressionMethod: number; uncompressedSize: number; crc32: number };
export function zipReader<T extends Member>(bytes: Buffer, zip: {
  readLocalFileHeaderPromise(entry: T, options: { minimal: true }): Promise<{ fileDataStart: number }>;
}) {
  async function compressed(entry: T) {
    const { fileDataStart } = await zip.readLocalFileHeaderPromise(entry, { minimal: true });
    return bytes.subarray(fileDataStart, fileDataStart + entry.compressedSize);
  }
  async function read(entry: T) {
    const raw = await compressed(entry);
    const data = entry.compressionMethod === 0 ? raw : inflateRawSync(raw);
    if (data.length !== entry.uncompressedSize || crc32(data) !== entry.crc32) throw Error("Invalid ZIP member: " + entry.fileName);
    return data.toString("utf8");
  }
  async function fingerprint(entry: T) {
    return Bun.SHA256.hash(await compressed(entry), "hex");
  }
  return { fingerprint, read };
}

export function plain(value?: string) {
  return (value ?? "").replace(/<[^>]*>/g, " ").replace(/&amp;/gi, "&").replace(/\s+/gu, " ").trim();
}

export function titleFor(name: string, suffix: string) {
  if (name.length + suffix.length <= 255) return name + suffix;
  const letters = Array.from(name);
  const available = 255 - Array.from(suffix).length;
  if (letters.length <= available) return name + suffix;
  const end = letters.lastIndexOf(" ", available - 1);
  return letters.slice(0, end > 0 ? end : available - 1).join("") + "…" + suffix;
}

export function filingUrl(cik: string, accession: string) {
  return "https://www.sec.gov/Archives/edgar/data/" + Number(cik) + "/" + accession.replaceAll("-", "") + "/" + accession + "-index.htm";
}
