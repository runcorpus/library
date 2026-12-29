import { $ } from "bun";
import { mkdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

export const initial = "2026-11-30";
export const parts = ["redirects", "authors", "works", "editions"] as const;
export type Part = typeof parts[number];
export type Release = Record<Part, { sha1: string; size: number }>;

const pinned: Release = {
  redirects: { sha1: "dab07586c5b70b1c2489fccd1748f4b594f0c1eb", size: 76214263 },
  authors: { sha1: "450ac03f20946e347d6739925dbe62b9ca113f7b", size: 793263272 },
  works: { sha1: "56d3bf1f6ceba8de83d8442a9b2a22e67ae4e251", size: 4123004703 },
  editions: { sha1: "14a1195853d3b1dc7ca9be5527af569c367ea318", size: 12739698596 },
};

function filename(date: string, part: Part) {
  return `ol_dump_${part}_${date}.txt.gz`;
}

export async function release(date: string): Promise<Release> {
  if (date === initial) return pinned;
  return metadata(date);
}

async function metadata(date: string): Promise<Release> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error("Expected YYYY-MM-DD");
  const url = "https://archive.org/metadata/ol_dump_" + date;
  const { files, metadata } = await $`curl -fsSL --retry 5 --retry-all-errors --max-time 90 ${url}`.json();
  if (metadata?.identifier !== "ol_dump_" + date || !Array.isArray(files))
    throw Error("Unexpected Open Library release " + date);
  const result = {} as Release;
  for (const part of parts) {
    const f = files.find((entry: { name: string }) => entry.name === filename(date, part));
    if (!f || !/^[a-f0-9]{40}$/.test(f.sha1) || !(Number(f.size) > 0))
      throw Error("Incomplete Open Library release " + date);
    result[part] = { sha1: f.sha1, size: Number(f.size) };
  }
  return result;
}

// Open Library promotes the four export links separately. Never follow a
// moving link for the actual download or mix files during a rollover.
export async function latestRelease() {
  let date = "";
  for (const part of parts) {
    const url = "https://openlibrary.org/data/" + filename("latest", part);
    const location = await $`curl -fsSI --retry 3 --retry-all-errors --max-time 30 -o /dev/null -w "%{redirect_url}" ${url}`.text();
    const next = /^https:\/\/archive\.org\/download\/ol_dump_(\d{4}-\d{2}-\d{2})\//.exec(location)?.[1];
    if (!next || location !== archiveUrl(next, part)) throw Error("Unexpected Open Library link for " + part);
    if (date && date !== next) throw Error("Open Library export dates disagree. Retry after rollover.");
    date = next;
    if (part !== parts.at(-1)) await Bun.sleep(1000);
  }
  const files = await metadata(date);
  if (date === initial && parts.some(p => files[p].sha1 !== pinned[p].sha1 || files[p].size !== pinned[p].size))
    throw Error("Pinned Open Library release has changed");
  return { date, files };
}

function archiveUrl(date: string, part: Part) {
  return `https://archive.org/download/ol_dump_${date}/${filename(date, part)}`;
}

if (import.meta.main) {
  const { date, files } = await latestRelease();
  const compressedBytes = parts.reduce((n, p) => n + files[p].size, 0);
  console.log(JSON.stringify({ date, compressedBytes, files }, null, 2));
}

// Resume only the current monolith. Verify the compressed bytes before any flush.
export async function archive(dir: string, date: string, part: Part, expected: Release[Part]) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, part + ".gz");
  const url = archiveUrl(date, part);
  for (let attempt = 0; attempt < 7; attempt++) {
    if (attempt) await Bun.sleep(1000 * 2 ** attempt);
    const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    if (size > expected.size) unlinkSync(file);
    if (size !== expected.size) {
      console.error("Fetching", url, "from byte", size);
      const response = await $`curl -fsSL --connect-timeout 30 --speed-time 120 --speed-limit 1024 -C - -o ${file} ${url}`.nothrow();
      if (response.exitCode !== 0) continue;
    }
    const hash = new Bun.CryptoHasher("sha1");
    for await (const chunk of Bun.file(file).stream()) hash.update(chunk);
    if (hash.digest("hex") === expected.sha1 && statSync(file).size === expected.size) return file;
    unlinkSync(file);
  }
  throw Error("Could not verify " + url);
}

export async function* rows(path: string) {
  const proc = Bun.spawn(["gzip", "-dc", path], { stdout: "pipe", stderr: "inherit" });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  try {
    for await (const chunk of proc.stdout) {
      const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
      pending = lines.pop()!;
      yield lines;
    }
    if (pending + decoder.decode() || await proc.exited !== 0) throw Error("Incomplete dump " + path);
  } finally {
    if (proc.exitCode === null) proc.kill();
    await proc.exited;
  }
}
