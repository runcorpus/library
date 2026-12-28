import { once } from "node:events";
import { unlink } from "node:fs/promises";
import { archives, counters, digest, download, pages, snapshot, url } from "./dump";
import { entries } from "./entry";
import { apply } from "./plan";

type Labels = Record<string, string>;
const parser = "enwiktionary/3";
const identity = {
  "source.snapshot": snapshot, "source.manifest": digest, "source.url": url, "source.parser": parser,
};

export function resume(sha256: string, labels: Labels) {
  if (!/^[a-f0-9]{64}$/.test(sha256) || !labels) throw new Error("Invalid STREAM context");
  const stats = counters();
  if (sha256 === "0".repeat(64)) return { start: 0, refresh: false, stats };
  const previous = labels["source.snapshot"];
  const complete = labels["source.complete"] === "true";
  if (labels["source.parser"] !== parser || !/^\d{8}$/.test(previous)) throw new Error("Wrong Wiktionary base");
  if (complete && previous < snapshot && labels["source.updated_through"]) {
    throw new Error("Reconcile the live corpus against the monthly inventory or start a fresh dump");
  }
  if (complete && previous < snapshot) return { start: 0, refresh: true, stats };
  const start = Number(labels["source.cursor"]);
  if (Object.entries(identity).some(([key, value]) => labels[key] !== value)
    || !Number.isInteger(start) || start < 1 || start > archives.length
    || labels["source.complete"] !== String(start === archives.length)
    || !["true", "false"].includes(labels["source.refresh"])) throw new Error("Incompatible Wiktionary checkpoint");
  for (const key of Object.keys(stats) as (keyof typeof stats)[]) {
    const n = Number(labels["source." + key]);
    if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid saved " + key);
    stats[key] = n;
  }
  if (stats.pages !== archives.slice(0, start).reduce((n, a) => n + a.pages, 0)) {
    throw new Error("Checkpoint differs from the Wiktionary page index");
  }
  return { start, refresh: labels["source.refresh"] === "true", stats };
}

async function emit(record: unknown) {
  if (!process.stdout.write(JSON.stringify(record) + "\n")) await once(process.stdout, "drain");
}

// Refresh only. Index old section identities by their original page range in
// memory. Removing a URL from its old bucket on a move prevents a later
// partition from deleting an already replaced entry.
async function inventory(base: string, start: number) {
  const buckets = archives.map(() => new Map<string, number>());
  let cursor: string | null = null;
  do {
    const args: string[] = cursor ? ["--cursor", cursor] : [];
    const result = await Bun.$`corpus scan ${base} --json --meta --limit 4096 ${args}`.json();
    for (const { url, meta } of result.items) {
      if (!url.startsWith("https://en.wiktionary.org/wiki/") || !Number.isSafeInteger(meta?.page)
        || !Number.isSafeInteger(meta.revision)) throw new Error("Invalid Wiktionary inventory");
      const index = archives.findIndex(a => meta.page <= a.last);
      if (index < 0) throw new Error("New dump ends before old page range");
      if (index >= start) buckets[index].set(url, meta.revision);
    }
    if (result.cursor !== null && (!result.cursor || result.cursor === cursor)) throw new Error("Invalid scan cursor");
    cursor = result.cursor;
  } while (cursor);
  return buckets;
}

async function main() {
  const { sha256, labels } = JSON.parse(await Bun.stdin.text());
  const { start, stats, refresh } = resume(sha256, labels);
  const plan = process.env.WIKTIONARY_PLAN;
  if (plan !== undefined) {
    if (start !== archives.length) throw new Error("Wiktionary changes require a completed dump");
    for await (const op of apply(plan, sha256, labels)) await emit(op);
    return;
  }
  if (start === archives.length) return;
  const old = refresh ? await inventory(sha256, start) : undefined;
  for (let i = start; i < archives.length; i++) {
    const archive = archives[i];
    const path = await download(archive);
    console.error("Verified", archive.file);
    const child = Bun.spawn(["bzip2", "-dc", path], { stdout: "pipe", stderr: "inherit" });
    const before = stats.pages;
    const languages = new Map<string, number>();
    try {
      for await (const page of pages(child.stdout, archive, stats)) {
        const prior = stats.sections;
        for (const { language, count, ...doc } of entries(page)) {
          stats.sections++;
          stats.senses += count;
          if (!language) {
            stats.unheaded++;
            console.error("No language heading", doc.url);
          } else languages.set(language, (languages.get(language) ?? 0) + 1);
          if (!count) stats.sparse++;
          if (doc.meta.description.endsWith("…") || doc.meta.title.endsWith("…")) stats.shortened++;
          if (old) {
            const same = old[i].get(doc.url) === page.revision;
            for (let j = i; j < archives.length; j++) if (old[j].delete(doc.url)) break;
            if (same) continue;
          }
          await emit(doc);
        }
        if (stats.sections === prior) stats.maintenance++;
        if (stats.pages % 100000 === 0) console.error("Pages", stats.pages, "sections", stats.sections);
      }
      if (await child.exited !== 0) throw new Error("Invalid compressed archive " + archive.file);
    } finally {
      if (child.exitCode === null) child.kill();
      await child.exited;
    }
    if (stats.pages - before !== archive.pages) throw new Error("Incomplete page range " + archive.file);
    if (old) {
      for (const url of old[i].keys()) await emit({ op: "delete", url });
      old[i].clear();
    }
    const { pages: total, main, signs, reconstructed, outside, empty, redirects, translations } = stats;
    if (total !== main + stats.appendix + signs + reconstructed + outside + empty + redirects + translations) throw new Error("Page count mismatch");
    console.error(JSON.stringify({ archive: archive.file, stats, languages: Object.fromEntries(languages) }));
    const complete = i + 1 === archives.length;
    await emit({ op: "label", labels: {
      ...identity, "source.cursor": String(i + 1), "source.complete": String(complete),
      "source.refresh": String(refresh),
      ...Object.fromEntries(Object.entries(stats).map(([k, n]) => ["source." + k, String(n)])),
    } });
    if (!complete) await emit({ op: "flush" });
    await unlink(path);
  }
}

if (import.meta.main) await main();
