import { join } from "node:path";
import { normalizeComparable } from "../../check-corpus";
import { catalog, type Page, lookup, plain, release, scratch, volumes, type Work } from "./catalog";
import { inventory, list, ownerName, texts } from "./source";

const base = "https://www.biodiversitylibrary.org/";
const mapping = "bhl-page-1";

function shorten(s: string, max = 255) {
  if (s.length <= max) return s;
  const chars = Array.from(s);
  if (chars.length <= max) return s;
  const prefix = chars.slice(0, max - 1).join("");
  return (prefix.replace(/\s+\S*$/u, "") || prefix) + "…";
}

function quality(text?: string): "blank" | "missing" | "unavailable" | "sparse" | undefined {
  if (text === undefined) return "missing";
  if (!text.trim()) return "blank";
  if (/^text unavailable for this page\.?$/i.test(text.trim())) return "unavailable";
  // A review flag, not an OCR correction or a reason to discard short captions.
  const sample = text.slice(0, 1000).replace(/\s/g, "");
  const letters = sample.replace(/[^\p{L}\p{N}]/gu, "").length;
  if (letters < 12 || letters < sample.length / 2) return "sparse";
}

export function document(work: Work, page: Page, text?: string) {
  const book = work.books[0];
  // A shared page can close one article and begin another. In that case
  // identify it by the volume and keep every article citation below.
  const first = page.parts.length === 1 && page.parts[0].item === work.item
    && !page.kind?.includes("Title Page") ? page.parts[0] : undefined;
  const year = plain(page.year || book.year || first?.date || "");
  const volume = book.volume || plain(page.volume || "") || first?.volume;
  const issue = plain(page.issue || "") || first?.issue;
  const name = first?.name || book.name;
  const locator = page.number || (page.seq ? (work.owner < 0 ? "Article scan " : "Scan ") + page.seq : "BHL page " + page.id);
  const suffix = " — " + shorten(locator, 70);
  const title = shorten(name, 255 - Array.from(suffix).length) + suffix;
  const details = [
    first && book.name, volume, year && !volume?.includes(year) && year,
    (first?.authors ?? book.authors)?.join(", ").replaceAll(",,", ","), plain(page.kind || ""), book.institution,
  ].filter(Boolean).join(" · ");
  const description = shorten(details || "Digitized page from BHL item " + work.item);
  if (!name || !title || !description || normalizeComparable(title) === normalizeComparable(description)
    || Array.from(title).length > 255 || Array.from(description).length > 255)
    throw Error("Unresolved page metadata " + page.id);
  const textStatus = quality(text);
  return {
    url: base + "page/" + page.id,
    meta: {
      title, description, pageId: page.id, itemId: work.item, titleId: book.id,
      publication: book.name, authors: book.authors, year: year || undefined,
      volume: volume || undefined, issue: issue || undefined, page: page.number || undefined,
      sequence: page.seq || undefined, textStatus,
      otherTitles: work.books.length > 1 ? work.books.slice(1).map(b =>
        ({ id: b.id, title: b.name, authors: b.authors })) : undefined,
      parts: page.parts.length ? page.parts.map(p => ({
        url: base + "part/" + p.id, title: p.name, authors: p.authors,
        itemId: p.item === work.item ? undefined : p.item,
        journal: p.journal === book.name ? undefined : p.journal,
        volume: p.volume || undefined, issue: p.issue || undefined,
        date: p.date || undefined, pages: p.range || undefined, sequence: p.sequence,
      })) : undefined,
    },
    body: textStatus && textStatus !== "sparse" ? undefined :
      { filetype: "txt", data_type: "text/plain", data: text! },
  };
}

function coverage() {
  return { pages: 0, text: 0, missing: 0, unavailable: 0, blank: 0, sparse: 0, linked: 0, multiple: 0,
    standalone: 0, mismatches: 0, duplicates: 0, extraFiles: 0, bytes: 0, sequenceGaps: 0,
    repeatedSequences: 0, unknownSequence: 0 };
}
type Counts = ReturnType<typeof coverage>;
type Receipt = { owner: number; hash: string; counts: Counts };
type Context = { sha256: string; labels: Record<string, string> };

function add(total: Counts, counts: Counts) {
  for (const key of Object.keys(total) as (keyof Counts)[]) {
    if (!Number.isSafeInteger(counts[key]) || counts[key] < 0) throw Error("Invalid coverage " + key);
    total[key] += counts[key];
  }
}

function receiptPath(digest: string) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw Error("Invalid receipt digest");
  return join(scratch, digest + ".json");
}

// The snapshot pins the per-volume receipts. Without a local match, reread
// that volume. Never infer that a missing OCR object means an item was deleted.
async function previous(digests: string[]) {
  const saved = new Map<number, Receipt>();
  for (const digest of digests) {
    const file = Bun.file(receiptPath(digest));
    if (!await file.exists()) continue;
    const data = await file.text();
    if (Bun.SHA256.hash(data, "hex") !== digest) throw Error("Changed receipt " + digest);
    for (const row of JSON.parse(data) as Receipt[]) saved.set(row.owner, row);
  }
  return saved;
}

async function prepare(work: Work, old?: Receipt) {
  const entries = await list("ocr/" + ownerName(work.owner) + "/");
  const files = inventory(work.owner, entries, new Map(work.pages.map(p => [p.id, p.seq])));
  const hash = Bun.SHA256.hash(JSON.stringify([work, entries]), "hex");
  if (old?.hash === hash) return { receipt: old };
  const ids = work.pages.map(p => p.id);
  const counts = coverage();
  const sequences = new Set<number>();
  counts.extraFiles = files.pages.size;
  counts.duplicates = files.duplicates;
  for (const p of work.pages) {
    const file = files.pages.get(p.id);
    if (file) {
      counts.extraFiles--;
      counts.bytes += file.size;
      if (p.seq && p.seq !== file.sequence) counts.mismatches++;
    }
    if (!p.seq) counts.unknownSequence++;
    else if (sequences.has(p.seq)) counts.repeatedSequences++;
    else sequences.add(p.seq);
    if (p.parts.length) counts.linked++;
    if (p.parts.length > 1) counts.multiple++;
  }
  counts.sequenceGaps = Math.max(0, ...sequences) - sequences.size;
  counts.pages = ids.length;
  if (work.owner < 0) counts.standalone = ids.length;
  const fetched = await texts(files, ids);
  return { work, fetched, receipt: { owner: work.owner, hash, counts } };
}

// A bounded, ordered prefetch window keeps network waits off the writer.
async function* ordered<T>(start: number, end: number, get: (i: number) => Promise<T>) {
  const queue: Promise<T>[] = [];
  for (let i = start; i < end; i++) {
    const next = get(i);
    next.catch(() => {}); // surfaced below in source order
    queue.push(next);
    if (queue.length >= 24) yield await queue.shift()!;
  }
  while (queue.length) yield await queue.shift()!;
}

// An explicit, untagged build session can stop at a partition boundary.
// The Corpusfile runs through to the end.
export async function stream(context: Context, maxPartitions = Infinity) {
  const { sha256, labels } = context;
  if (!/^[a-f0-9]{64}$/.test(sha256) || !labels) throw Error("Invalid STREAM context");
  const items = process.env.BHL_ITEMS?.split(",").map(Number).sort((a, b) => a - b) ?? [];
  if (items.some(id => !Number.isSafeInteger(id) || id <= 0) || new Set(items).size !== items.length)
    throw Error("Expected a comma-separated list of distinct BHL item IDs");
  const scope = items.join(",") || "all";
  const fresh = /^0+$/.test(sha256);
  const refresh = !fresh && labels["source.complete"] === "true";
  const resume = !fresh && !refresh;
  const pin = await release();
  const identity = {
    "source.catalog": pin.digest, "source.snapshot": pin.date, "source.scope": scope, "source.mapping": mapping,
  };
  if (!fresh && (labels["source.mapping"] !== mapping || labels["source.scope"] !== scope
    || labels["source.snapshot"] > pin.date || (resume && (labels["source.complete"] !== "false"
    || labels["source.catalog"] !== pin.digest)))) throw Error("Incompatible BHL checkpoint. Rebuild from a fresh base.");
  const db = await catalog(pin);
  try {
    const units = volumes(db, items);
    if (!units.length) throw Error("Empty catalog");
    const expected = units.reduce((n, unit) => n + unit.count, 0);
    const read = lookup(db);
    const interval = items.length ? 5 : 5_000;
    const start = resume ? Number(labels["source.cursor"]) : 0;
    const digests: string[] = fresh ? [] : JSON.parse(labels["source.receipts"]);
    const saved = refresh ? await previous(digests) : new Map<number, Receipt>();
    if (refresh) digests.length = 0;
    const total = coverage();
    if (resume) {
      add(total, JSON.parse(labels["source.coverage"]));
      if (!Number.isInteger(start) || start <= 0 || start >= units.length || start !== digests.length * interval
        || total.pages !== units.slice(0, start).reduce((n, unit) => n + unit.count, 0))
        throw Error("Invalid BHL cursor");
    }
    let emitted = 0, deleted = 0, transferred = 0, individual = 0, skipped = 0;
    let output = "";
    async function drain() {
      if (output) await Bun.stdout.write(output);
      output = "";
    }
    console.error("BHL", { ...identity, expected, units: units.length, start });
    for (let from = start; from < units.length; from += interval) {
      const end = Math.min(units.length, from + interval);
      const receipts: Receipt[] = [];
      for await (const unit of ordered(from, end, i => {
        const { owner, count } = units[i];
        const work = read(owner);
        if (work.pages.length !== count) throw Error("Failed page join for " + owner);
        return prepare(work, saved.get(owner));
      })) {
        const { receipt, work, fetched } = unit;
        const counts = receipt.counts;
        if (work && fetched) {
          transferred += fetched.bytes;
          individual += fetched.individual;
          for (const page of work.pages) {
            const doc = document(work, page, fetched.result.get(page.id));
            if (doc.body) counts.text++;
            if (doc.meta.textStatus) counts[doc.meta.textStatus]++;
            output += JSON.stringify(doc) + "\n";
            emitted++;
            if (output.length >= 262144) await drain();
          }
        } else skipped += counts.pages;
        if (counts.pages !== counts.text + counts.missing + counts.blank + counts.unavailable)
          throw Error("Incomplete page coverage");
        receipts.push(receipt);
        add(total, counts);
        if (receipts.length % 250 === 0) console.error("BHL progress", from + receipts.length, total.pages, transferred);
      }
      const data = JSON.stringify(receipts);
      const digest = Bun.SHA256.hash(data, "hex");
      await Bun.write(receiptPath(digest), data);
      digests.push(digest);
      const complete = end === units.length;
      if (complete) {
        if (total.pages !== expected) throw Error("Catalog count mismatch");
        if ((await release()).digest !== pin.digest) throw Error("BHL metadata changed during import");
        if (refresh && labels["source.catalog"] !== pin.digest) {
          const find = db.query<{ owner: number }, [number]>("SELECT owner FROM page WHERE id=?");
          const selected = new Set(units.map(u => u.owner));
          let cursor = "", seen = 0;
          do {
            const args = cursor ? ["--cursor", cursor] : [];
            const result = await Bun.$`corpus scan ${sha256} --limit 4096 --json ${args}`.json();
            for (const { url } of result.items) {
              const id = Number(url.slice((base + "page/").length));
              if (!id || url !== base + "page/" + id) throw Error("Invalid previous page " + url);
              seen++;
              if (!selected.has(find.get(id)?.owner ?? 0)) {
                output += JSON.stringify({ op: "delete", url }) + "\n";
                deleted++;
                if (output.length >= 262144) await drain();
              }
            }
            cursor = result.cursor;
          } while (cursor);
          if (seen !== JSON.parse(labels["source.coverage"]).pages) throw Error("Incomplete previous snapshot scan");
        }
      }
      // A refresh seals changed works and deletions together.
      if (complete || !refresh) {
        const state = {
          ...identity, "source.cursor": String(end), "source.complete": String(complete),
          "source.receipts": JSON.stringify(digests), "source.coverage": JSON.stringify(total),
        };
        if (!refresh || emitted || deleted || Object.entries(state).some(([k, v]) => labels[k] !== v))
          output += JSON.stringify({ op: "label", labels: state }) + "\n";
        if (!complete) output += JSON.stringify({ op: "flush" }) + "\n";
        await drain();
        console.error(JSON.stringify({ end, digest, ...total, emitted, skipped, deleted, transferred, individual }));
        if (!complete && end - start >= maxPartitions * interval) return;
      }
    }
  } finally {
    db.close();
  }
}

if (import.meta.main) await stream(JSON.parse(await Bun.stdin.text()));
