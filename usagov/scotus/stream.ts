import { orderEntries } from "./orders";
import { court, dates, download, downloads, inventory, pages, type Source } from "./source";
import { document, type Entry } from "./documents";

const emit = (row: unknown) => Bun.stdout.write(JSON.stringify(row) + "\n");
const hash = (items: unknown) => Bun.SHA256.hash(JSON.stringify(items), "hex");

async function previous(snapshot: string, skip: Set<string>, recheck: boolean) {
  const existing = new Map<string, { urls: Set<string>; modified?: string }>();
  let cursor = "";
  do {
    const args = [...(recheck ? ["--meta"] : []), ...(cursor ? ["--cursor", cursor] : [])];
    const page = await Bun.$`corpus scan ${snapshot} --limit 4096 --json ${args}`.json();
    for (const { url, meta } of page.items) {
      const base = url.split("#")[0];
      if (!base.startsWith(court + "/")) throw new Error("Unexpected URL " + base);
      if (skip.has(base)) continue;
      if (!existing.has(base)) existing.set(base, { urls: new Set(), modified: meta?.modified });
      existing.get(base)!.urls.add(url);
    }
    cursor = page.cursor;
  } while (cursor);
  return existing;
}

function partitions(files: Source[]) {
  const batches: Source[][] = [];
  for (const file of files) {
    const last = batches.at(-1);
    if (file.volume || !last || last.length >= 24 || last[0].term !== file.term || last[0].volume) {
      batches.push([file]);
    } else last.push(file);
  }
  return batches;
}

export async function build(
  files: Source[], guide: string[], sha256: string, labels: Record<string, string>, currentTerm: string,
) {
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error("Invalid STREAM context");
  const fresh = /^0+$/.test(sha256);
  const target = hash([files, hash(guide)]);
  const pending = labels["source.pending"];
  const same = !fresh && target === labels["source.snapshot"];
  const today = new Date().toISOString().slice(0, 10);
  const recheck = process.env.SCOTUS_RECHECK;
  if (same && !pending && labels["source.checked"] === today && !recheck) return;
  const checkHistory = new Date(today).getUTCDay() === 0 || recheck === "all";
  const batches = partitions(files);
  const resume = !fresh && pending === target;
  const start = resume ? Number(labels["source.cursor"]) : 0;
  if (!Number.isInteger(start) || start < 0 || start > batches.length) throw new Error("Invalid checkpoint");
  const current = new Set(files.map(f => f.url));
  if (current.size !== files.length || !current.size) throw new Error("Invalid source inventory");
  // The end of the 2021 table repeats opening day of the 2022 term with a
  // dead filename. Retire it only while the working 2022 list is present.
  const outdated = court + "/orders/courtorders/100322zor_c18e.pdf";
  if (current.has(court + "/orders/courtorders/100322zor_fcgj.pdf")) current.delete(outdated);
  // The standalone opening list for 2016 is missing. Volume 580 prints
  // the October 3 dispositions beginning with No. 15–1493, Mann.
  if (files.some(f => f.volume === 580)) current.delete(court + "/orders/courtorders/100316zor_9ol1.pdf");
  const forced = new Set(recheck?.split(",").filter(u => u !== "all" && u !== "current"));
  for (const url of forced) if (!current.has(url)) throw new Error("Unknown PDF " + url);
  const remaining = new Set(batches.slice(start).flat().map(f => f.url));
  const baseline = labels["source.snapshot"];
  if (!fresh && !baseline && !pending) throw new Error("Unknown SCOTUS baseline");
  const old = fresh || (resume && !baseline && labels["source.initial"] === "1")
    ? new Map<string, { urls: Set<string>; modified?: string }>()
    : await previous(sha256, current.difference(remaining), !!baseline);
  const versions: Record<string, string> = {};
  const group = (f: Source) => f.volume ? (f.volume < 586 ? "bound" : "reports" + f.term)
    : (f.cases.length ? "opinions" : "orders") + f.term;
  for (const [key, groupFiles] of Map.groupBy(files, group)) {
    versions[key] = hash([groupFiles, key === "bound" ? hash(guide) : ""]).slice(0, 24);
  }
  const prior = JSON.parse(labels["source.versions"] ?? "{}");
  console.error(JSON.stringify({ files: files.length, batches: batches.length, start, target,
    today, currentTerm, checkHistory }));
  let refreshed = 0;
  let deferred = 0;
  for (let i = start; i < batches.length; i++) {
    let dirty = false;
    for (const file of batches[i]) {
      if (!current.has(file.url)) continue;
      const before = old.get(file.url);
      old.delete(file.url);
      if (same && forced.size && !forced.has(file.url) && before) continue;
      const key = group(file);
      const unchanged = before && prior[key] === versions[key] && (!pending || resume) && !forced.has(file.url);
      // Defer only existing PDFs from unchanged listings. Remove their URLs
      // from the deletion candidates above even when no request is due.
      if (unchanged && !checkHistory && file.term !== currentTerm) {
        deferred++;
        continue;
      }
      const result = await download(file.url, unchanged ? before.modified : undefined);
      if (!result) continue;
      refreshed++;
      const lookup = file.volume && file.volume >= 108 && file.volume < 586 ?
        "https://www.govinfo.gov/metadata/pkg/USREPORTS-" + file.volume + "/mods.xml" : undefined;
      const [extracted, index] = await Promise.all([
        pages(result.bytes, file.url.includes("/pdfs/USReports/")),
        lookup ? download(lookup) : undefined,
      ]);
      let entries: Entry[];
      if (file.volume) {
        const { reportEntries } = await import("./reports");
        const related = files.filter(f => !f.volume && f.type === "Opinion" &&
          f.cases[0].citation?.startsWith(file.volume + " U.S. ")).flatMap(f => f.cases);
        entries = reportEntries(file, extracted, guide, index && new TextDecoder().decode(index.bytes), related);
      } else if (file.cases.length) {
        const { opinionEntries } = await import("./opinions");
        entries = opinionEntries(file, extracted);
      } else entries = orderEntries(file, extracted);
      if (!entries.length) throw new Error("No records " + file.url);
      const seen = new Set<string>();
      const counts: Record<string, number> = {};
      for (const entry of entries) {
        const record = document(file, entry, result.modified);
        if (seen.has(record.url)) throw new Error("Duplicate " + record.url);
        seen.add(record.url);
        const type = record.meta.type;
        counts[type] = (counts[type] || 0) + 1;
        before?.urls.delete(record.url);
        await emit(record);
      }
      for (const url of before?.urls ?? []) await emit({ op: "delete", url });
      const stats = (native: number) => ({ native, derived: entries.length - native, missing: 0 });
      console.error(JSON.stringify({ url: file.url, batch: i + 1, bytes: result.bytes.length,
        index: index && { url: lookup, bytes: index.bytes.length, sha256: Bun.SHA256.hash(index.bytes, "hex") },
        sha256: Bun.SHA256.hash(result.bytes, "hex"), modified: result.modified, pages: extracted.length,
        documents: seen.size, deleted: before?.urls.size ?? 0, counts,
        title: stats(entries.filter(e => e.nativeTitle).length),
        description: stats(entries.filter(e => e.nativeDescription).length) }));
      dirty = true;
    }
    if (dirty) {
      await emit({ op: "label", labels: {
        "source.pending": target, "source.cursor": String(i + 1),
        "source.initial": fresh || (resume && labels["source.initial"] === "1") ? "1" : "",
      } });
      await emit({ op: "flush" });
    }
  }
  console.error(JSON.stringify({ refreshed, deferred, notModified: downloads.notModified }));
  // A day of 304s should not publish a new snapshot just to change a date.
  if (same && !pending && !refreshed && !old.size) return;
  for (const [base, gone] of old) {
    if (current.has(base)) throw new Error("Unprocessed file " + base);
    for (const url of gone.urls) await emit({ op: "delete", url });
  }
  await emit({ op: "label", labels: {
    "source.snapshot": target, "source.checked": today, "source.files": String(current.size),
    "source.versions": JSON.stringify(versions), "source.pending": "", "source.cursor": "", "source.initial": "",
  } });
}

if (import.meta.main) {
  const { sha256, labels } = JSON.parse(await Bun.stdin.text());
  // A missing local tag would otherwise turn --resume into a full import.
  if (process.env.SCOTUS_BASE && process.env.SCOTUS_BASE !== sha256) {
    throw new Error("SCOTUS refresh did not start from the pinned public snapshot");
  }
  const start = Date.now();
  const { files, currentTerm } = await inventory();
  const guide = (await download(dates))!;
  console.error("Historical dates", dates, guide.bytes.length, Bun.SHA256.hash(guide.bytes, "hex"));
  await build(files, await pages(guide.bytes), sha256, labels, currentTerm);
  console.error(JSON.stringify({ downloads, elapsedSeconds: (Date.now() - start) / 1000 }));
}
