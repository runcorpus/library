import { mkdir, readdir, rename, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { buildSliceUrls, fetchSlice, mergeGdeltItems, type GdeltArticleItem } from "./gdelt";

export const DAY_SLICES = 96;
const cache = resolve(process.env.GDELT_STORE_DIR ?? join(import.meta.dir, ".slices"));

function sliceName(url: string, legacy: boolean) {
  return url.split("/").at(-1)!.replace(".gkg.csv.zip", legacy ? ".json.gz" : ".v2.json.gz");
}

export function sliceWindow(end: string, count = DAY_SLICES) {
  if (!/^\d{10}(00|15|30|45)00$/.test(end)) throw new Error("Expected a UTC GDELT quarter-hour timestamp");
  if (!Number.isSafeInteger(count) || count < 1 || count > DAY_SLICES) throw new Error("Invalid slice count");
  return buildSliceUrls(end, count).reverse();
}

async function cacheWindow(urls: string[], concurrency: number, legacy: boolean) {
  await mkdir(cache, { recursive: true });
  const missing: string[] = [];
  for (const url of urls) {
    if (!(await Bun.file(join(cache, sliceName(url, legacy))).exists())) missing.push(url);
  }
  for (let i = 0; i < missing.length; i += concurrency) {
    await Promise.all(missing.slice(i, i + concurrency).map(async url => {
      const items = await fetchSlice(url, legacy);
      const path = join(cache, sliceName(url, legacy));
      const tmp = path + "." + crypto.randomUUID() + ".tmp";
      await Bun.write(tmp, gzipSync(JSON.stringify(items), { level: 1 }));
      await rename(tmp, path);
    }));
    console.error(`Cached ${Math.min(i + concurrency, missing.length)}/${missing.length} new GKG slices`);
  }
  return missing.length;
}

// Merge retained occurrences again when a slice enters or leaves. A URL
// survives until its last occurrence leaves the rolling window.
export async function reconcile(
  previous: string[],
  current: string[],
  read: (url: string) => Promise<GdeltArticleItem[]>,
) {
  const before = new Set(previous);
  const after = new Set(current);
  const affected = new Set<string>();
  if (before.size) {
    for (const url of [...previous, ...current]) {
      if (before.has(url) && after.has(url)) continue;
      for (const item of await read(url)) affected.add(item.url);
    }
    if (!affected.size) return { deleted: [], items: [] };
  }
  const live = new Map<string, GdeltArticleItem>();
  for (const url of current) {
    for (const item of await read(url)) {
      if (before.size && !affected.has(item.url)) continue;
      const prior = live.get(item.url);
      live.set(item.url, prior ? mergeGdeltItems(prior, item) : item);
    }
  }
  const deleted = [...affected].filter(url => !live.has(url)).sort();
  return { deleted, items: [...live.values()] };
}

export async function prepareWindow(
  end: string, previous?: string,
  { count = DAY_SLICES, concurrency = 4, legacyBase = false, legacyPending = false } = {},
) {
  const current = sliceWindow(end, count);
  const prior = previous ? sliceWindow(previous, count) : [];
  if (previous && previous > end) throw new Error("GDELT cursor moved backwards");
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new Error("Invalid concurrency");

  // Distinct filenames make every slice new on the first resume, even for
  // an unchanged window. Verify the old pinned inputs before replacing them.
  const old = new Set([...(legacyBase ? prior : []), ...(legacyPending ? current : [])]);
  const next = new Set([...(legacyBase ? [] : prior), ...current]);
  const downloaded = await cacheWindow([...old], concurrency, true)
    + await cacheWindow([...next], concurrency, false);
  const hashes = new Map<string, string>();
  async function read(file: string) {
    const json = gunzipSync(await Bun.file(join(cache, file)).arrayBuffer());
    hashes.set(file, Bun.SHA256.hash(json, "hex"));
    const items = JSON.parse(json.toString());
    if (!Array.isArray(items) || !items.length) throw new Error("Invalid cached slice " + file);
    return items;
  }
  const before = prior.map(url => sliceName(url, legacyBase));
  const after = current.map(url => sliceName(url, false));
  const delta = await reconcile(before, after, read);
  const pending = legacyPending ? current.map(url => sliceName(url, true)) : after;
  for (const file of [...before, ...pending]) if (!hashes.has(file)) await read(file);
  const digest = (files: string[]) => Bun.SHA256.hash(files.map(file => hashes.get(file)).join(""), "hex");
  return { downloaded, ...delta, previousDigest: digest(before), pendingDigest: digest(pending), digest: digest(after) };
}

// Keep the last committed window until the next build has also succeeded.
export async function pruneBefore(previous: string) {
  const oldest = sliceName(sliceWindow(previous)[0]!, true);
  for (const file of await readdir(cache)) {
    if (/^\d{14}\.(?:v2\.)?json\.gz$/.test(file) && file < oldest) await unlink(join(cache, file));
  }
}
