import { crc32, inflateRawSync } from "node:zlib";

// NARA publishes paired, dated Info-ZIP archives. Pin both the S3 validators
// and SHA-256 of each central directory through EOF, including the ZIP64 footer.
// A refresh replaces both pins and starts a new index (the export has no delta).
export const snapshot = "2026-09-14";
export const archives = {
  authorities: {
    size: 48_559_426, directory: 48_343_235, files: 1960,
    etag: "6b4bd5bccbc5394e1fefdd29325df604-6",
    sha256: "00cc753be72a81fd3badd6f52c2c34013c453ca046ed27773d5a2c638ad668ee",
  },
  descriptions: {
    size: 217_242_443_379, directory: 217_203_314_975, files: 366447,
    etag: "77fa675ba431295261f66892fc96d5e1-6475",
    sha256: "f013bd2a45e35eba64a68ddab7646c552330f45c69c5ce774879bde5c675973c",
  },
};

type Archive = keyof typeof archives;
export type Member = {
  path: string;
  start: number;
  end: number;
  compressed: number;
  expanded: number;
  crc: number;
};

async function range(key: Archive, start: number, end: number) {
  const url = `https://nara-national-archives-catalog.s3.us-east-2.amazonaws.com/zip/nac_export_${key}_${snapshot}.zip`;
  const { size, etag } = archives[key];
  if (start < 0 || start >= end || end > size) throw new Error("Invalid ZIP range");
  const validator = `"${etag}"`;
  const bytes = `bytes=${start}-${end - 1}`;
  for (let attempt = 0; ; attempt++) {
    let retry = true;
    let wait = 1000 * 2 ** attempt;
    try {
      const response = await fetch(url, {
        headers: { Range: bytes, "If-Match": validator },
        signal: AbortSignal.timeout(120_000),
        redirect: "error",
      });
      if (response.status !== 206 || response.headers.get("etag") !== validator ||
          response.headers.get("content-range") !== `bytes ${start}-${end - 1}/${size}`) {
        retry = response.status === 429 || response.status >= 500;
        const after = response.headers.get("retry-after");
        if (after) wait = Math.max(wait, Number(after) * 1000 || Date.parse(after) - Date.now() || 0);
        await response.body?.cancel();
        throw new Error(`Invalid ${key} ${bytes} response (HTTP ${response.status})`);
      }
      const result = Buffer.from(await response.arrayBuffer());
      if (result.length !== end - start) throw new Error(`Short ${key} ${bytes} read`);
      return result;
    } catch (error) {
      if (!retry || attempt >= 4 || wait > 120_000) throw error;
      console.error(`Retrying ${key} ${bytes} in ${wait} ms`);
      await Bun.sleep(wait);
    }
  }
}

// Neither archive needs to be materialized. Only local header offsets exceed
// 32 bits in this release, so the sole ZIP64 field is the offset (tag 1).
export async function members(key: Archive): Promise<Member[]> {
  const pin = archives[key];
  const data = await range(key, pin.directory, pin.size);
  if (Bun.SHA256.hash(data, "hex") !== pin.sha256) throw new Error(`Changed ${key} directory`);
  const files: Member[] = [];
  let i = 0;
  while (data.readUInt32LE(i) === 0x02014b50) {
    const nameEnd = i + 46 + data.readUInt16LE(i + 28);
    const extraEnd = nameEnd + data.readUInt16LE(i + 30);
    const path = data.toString("utf8", i + 46, nameEnd);
    let start = data.readUInt32LE(i + 42);
    if (start === 0xffffffff) {
      for (let j = nameEnd; j < extraEnd; j += 4 + data.readUInt16LE(j + 2)) {
        if (data.readUInt16LE(j) === 1 && data.readUInt16LE(j + 2) === 8) {
          start = Number(data.readBigUInt64LE(j + 4));
          break;
        }
      }
    }
    const last = files.at(-1);
    if (last && !last.end) last.end = start;
    if (path.endsWith(".jsonl")) {
      if (start === 0xffffffff || start >= pin.directory || data.readUInt16LE(i + 10) !== 8 ||
          (last && last.start >= start)) throw new Error(`Unexpected ZIP layout at ${path}`);
      files.push({
        path, start, end: 0, compressed: data.readUInt32LE(i + 20),
        expanded: data.readUInt32LE(i + 24), crc: data.readUInt32LE(i + 16),
      });
    } else if (!path.endsWith("/") && path !== "output.log" && path !== "nohup.out") {
      throw new Error(`Unexpected ZIP member ${path}`);
    }
    i = extraEnd + data.readUInt16LE(i + 32);
  }
  if (files.length !== pin.files) throw new Error(`Incomplete ${key} inventory`);
  if (!files.at(-1)!.end) files.at(-1)!.end = pin.directory;
  return files;
}

const MiB = 1024 * 1024;

// Group consecutive members for I/O. Directory headers between members are
// tiny, but never fetch unrelated records to bridge gaps in a sample.
function* batches(files: Member[]) {
  for (let i = 0; i < files.length;) {
    const first = i++;
    while (i < files.length && files[i].end - files[first].start <= 16 * MiB &&
           files[i].start >= files[i - 1].end && files[i].start - files[i - 1].end < 1024) i++;
    yield files.slice(first, i);
  }
}

function unpack(file: Member, data: Buffer) {
  const offset = 30 + data.readUInt16LE(26) + data.readUInt16LE(28);
  if (data.readUInt32LE(0) !== 0x04034b50 || data.readUInt16LE(8) !== 8 ||
      data.toString("utf8", 30, 30 + data.readUInt16LE(26)) !== file.path ||
      offset + file.compressed !== data.length) throw new Error(`Bad header for ${file.path}`);
  const raw = inflateRawSync(data.subarray(offset), { maxOutputLength: file.expanded });
  if (raw.length !== file.expanded || crc32(raw) !== file.crc) throw new Error(`Corrupt ${file.path}`);
  return raw;
}

export async function* contents(key: Archive, files: Member[]) {
  const queue = batches(files);
  function next() {
    const { value: batch } = queue.next();
    if (batch) return range(key, batch[0].start, batch.at(-1)!.end)
      .then(data => ({ batch, data }), (error: Error) => ({ error }));
  }
  // Keep one request in flight while parsing, with a single ordered writer.
  let pending = next();
  while (pending) {
    const result = await pending;
    if ("error" in result) throw result.error;
    pending = next();
    const { batch, data } = result;
    const base = batch[0].start;
    for (const file of batch) {
      yield { path: file.path, raw: unpack(file, data.subarray(file.start - base, file.end - base)) };
    }
  }
}

export function* rows(raw: Buffer, path: string) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let line = 0;
  for (let pos = 0; pos < raw.length;) {
    const newline = raw.indexOf(10, pos);
    const end = newline < 0 ? raw.length : newline;
    line++;
    try {
      yield JSON.parse(decoder.decode(raw.subarray(pos, end)));
    } catch {
      throw new Error(`Invalid JSONL at ${path}:${line}`);
    }
    pos = end + 1;
  }
}
