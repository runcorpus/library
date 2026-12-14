import { mkdir, readdir, rename, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { buildSliceUrls, fetchSlice, mergeGdeltItems, type GdeltArticleItem } from "./gdelt";

export const DAY_SLICES = 96;
const cache = resolve(process.env.GDELT_STORE_DIR ?? join(import.meta.dir, ".slices"));

function sliceName(url: string) {
  return url.split("/").at(-1)!.replace(".gkg.csv.zip", ".json.gz");
}

export function sliceWindow(end: string, count = DAY_SLICES) {
  if (!/^\d{10}(00|15|30|45)00$/.test(end)) throw new Error("Expected a UTC GDELT quarter-hour timestamp");
  if (!Number.isSafeInteger(count) || count < 1 || count > DAY_SLICES) throw new Error("Invalid slice count");
  return buildSliceUrls(end, count).reverse();
}

async function cacheWindow(urls: string[], concurrency: number) {
  await mkdir(cache, { recursive: true });
  const missing: string[] = [];
  for (const url of urls) {
    if (!(await Bun.file(join(cache, sliceName(url))).exists())) missing.push(url);
  }
  for (let i = 0; i < missing.length; i += concurrency) {
    await Promise.all(missing.slice(i, i + concurrency).map(async url => {
      const items = await fetchSlice(url);
      const path = join(cache, sliceName(url));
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

export async function prepareWindow(end: string, previous?: string, count = DAY_SLICES, concurrency = 4) {
  const current = sliceWindow(end, count);
  const prior = previous ? sliceWindow(previous, count) : [];
  if (previous && previous > end) throw new Error("GDELT cursor moved backwards");
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new Error("Invalid concurrency");
  const downloaded = await cacheWindow([...new Set([...prior, ...current])], concurrency);
  const hashes = new Map<string, string>();
  const delta = await reconcile(prior, current, async url => {
    const bytes = await Bun.file(join(cache, sliceName(url))).arrayBuffer();
    const json = gunzipSync(bytes);
    hashes.set(url, Bun.SHA256.hash(json, "hex"));
    const items = JSON.parse(json.toString());
    if (!Array.isArray(items) || !items.length) throw new Error(`Invalid cached slice for ${url}`);
    return items;
  });
  // Check reconstructed slices before emitting any mutations, including on a cold cache.
  const digest = (urls: string[]) => Bun.SHA256.hash(urls.map(url => hashes.get(url)).join(""), "hex");
  return { downloaded, ...delta, previousDigest: digest(prior), digest: digest(current) };
}

// Keep the last committed window until the next build has also succeeded.
export async function pruneBefore(previous: string) {
  const oldest = sliceName(sliceWindow(previous)[0]!);
  for (const file of await readdir(cache)) {
    if (/^\d{14}\.json\.gz$/.test(file) && file < oldest) await unlink(join(cache, file));
  }
}
