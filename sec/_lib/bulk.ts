import { $ } from "bun";
import { mkdir, rename, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { directory, download } from "../shared";

const archives = {
  submissions: "daily-index/bulkdata/submissions.zip",
  companyfacts: "daily-index/xbrl/companyfacts.zip",
};
type Archive = keyof typeof archives;

// A missing or weak validator must never produce a reusable cache key.
export function version(name: Archive, etag: string, size: number) {
  if (!/^"[^"]+"$/.test(etag) || !Number.isSafeInteger(size) || size <= 0) return "";
  return Bun.SHA256.hash(JSON.stringify([archives[name], etag, size]), "hex");
}

export async function probe(name: Archive) {
  const url = "https://www.sec.gov/Archives/edgar/" + archives[name];
  const result = await $`curl -fsSI --retry 3 --connect-timeout 15 --max-time 60 -A "Corpus Sys hello@runcorpus.com" ${url}`.quiet().nothrow();
  if (result.exitCode !== 0) return "";
  const headers = result.text().trim().split(/\r?\n\r?\n/).at(-1)!;
  if (!/^HTTP\/\S+ 200\b/.test(headers)) return "";
  const etag = /^etag:[ \t]*(.+)$/im.exec(headers)?.[1].trim() ?? "";
  const size = Number(/^content-length:[ \t]*(\d+)[ \t]*$/im.exec(headers)?.[1]);
  return version(name, etag, size);
}

export async function bulk(name: Archive) {
  await mkdir(directory, { recursive: true });
  const target = join(directory, name + ".zip");
  const root = process.env.SEC_BULK_CACHE;
  if (!root) return download(archives[name], target, true);

  // All runners use the same workspace-relative cache path. The per-collection
  // state cache contains only derived data, never a second copy of the ZIP.
  const folder = resolve(root, name);
  await mkdir(folder, { recursive: true });
  const file = join(folder, name + ".zip");
  const key = process.env["SEC_" + name.toUpperCase() + "_VERSION"];
  const validator = Bun.file(file + ".validator");
  if (await validator.exists()) {
    const saved = await validator.json().catch(() => null);
    if (!key || !saved || version(name, saved.etag, Bun.file(file).size) !== key)
      await validator.delete();
  }
  // download rechecks the stored SHA-256 and the live ETag before reuse.
  await download(archives[name], file, true);
  const { etag } = await validator.json();
  if (key && version(name, etag, Bun.file(file).size) !== key) {
    throw Error("SEC " + name + " changed during refresh. Retry with a new source version.");
  }
  await symlink(file, target + ".tmp");
  await rename(target + ".tmp", target);
}
