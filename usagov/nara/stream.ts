import {
  authorities, dates, exclusion, headings, links, plain, sensitive, transcriptions,
  type Description, type Transcript, type Variants,
} from "./catalog";
import { archives, contents, members, rows, snapshot, type Member } from "./source";

const levels = {
  recordGroup: "Record group", collection: "Collection", series: "Series", fileUnit: "File unit", item: "Item",
};

function comparable(text: string) {
  return text.normalize("NFKC").toLowerCase()
    .replace(/[\u2026.!?'"\x60()[\]{}:;,/\\|_–—-]+/g, " ").replace(/\s+/g, " ").trim();
}

function usable(text: string) {
  return /[\p{L}\d]/u.test(text) &&
    !/^(?:n\/a|na|none|null|undefined|untitled|todo|tbd|placeholder|unknown|\d+|[a-z]{0,4}[-_]?\d{4,}|[a-f0-9]{32,64}|[0-9a-f]{8}-[0-9a-f-]{27})$/i.test(text);
}

function shorten(text: string) {
  if (text.length <= 255) return text;
  const chars = Array.from(text);
  if (chars.length <= 255) return text;
  const head = chars.slice(0, 254).join("");
  return (head.replace(/\s+\S*$/, "") || head).trimEnd() + "…";
}

function list<T>(values: T[]) {
  return values.length ? values : undefined;
}

function document(r: Description, variants: Variants, contributions: Transcript[] = []) {
  const { naId, levelOfDescription: level } = r;
  if (r.recordType !== "description" || !Object.hasOwn(levels, level) ||
      !Number.isSafeInteger(naId) || naId <= 0) throw new Error(`Unknown description at NAID ${naId}`);
  const excluded = exclusion(r);
  if (excluded) return { excluded } as const;
  const url = `https://catalog.archives.gov/id/${naId}`;
  const parents = r.ancestors ?? [];
  const root = parents[0] ?? r;
  const group = root.recordGroupNumber != null ? `Record Group ${root.recordGroupNumber}`
    : root.collectionIdentifier ? `Collection ${plain(root.collectionIdentifier)}` : undefined;
  const hierarchy = parents.map(p => plain(p.title));
  const creators = headings(r.creators ?? parents.flatMap(p => p.creators ?? []), variants);
  const subjects = headings(r.subjects, variants);
  const contributors = headings(r.contributors, variants);
  const aliases = [...new Set([...creators.aliases, ...subjects.aliases, ...contributors.aliases])];
  const recordDates = dates(r);
  const localIdentifier = plain(r.localIdentifier);
  const otherTitles = (r.otherTitles ?? []).map(plain).filter(Boolean);
  const kind = levels[level as keyof typeof levels];
  const nativeTitle = plain(r.title);
  const scope = plain(r.scopeAndContentNote);
  const original = [nativeTitle, ...otherTitles, plain(r.subtitle)].find(usable) ||
    `${kind} ${localIdentifier || nativeTitle || "NAID " + naId} in ${hierarchy.at(-1) || group || "the National Archives Catalog"}`;
  const title = shorten(original);
  const parent = hierarchy.at(-1);
  const facts = [
    parent ? `${kind} in ${parent}` : group || kind,
    recordDates.coverage ?? recordDates.inclusive ?? recordDates.production?.join(", "),
    ...(r.generalRecordsTypes ?? []).map(plain),
    r.seriesCount != null ? `${r.seriesCount} series` : undefined,
    creators.names[0],
  ].filter(Boolean).join(" · ");
  const notes = [
    scope, plain(r.functionAndUse), plain(r.subtitle), plain(r.arrangement), plain(r.dateNote),
    ...(r.generalNotes ?? []).map(plain), ...(r.findingAids ?? []).map(a => plain(a.note)),
  ].filter(Boolean);
  const described = [scope, plain(r.functionAndUse), facts, ...notes, `${facts} · National Archives Identifier ${naId}`]
    .find(text => usable(text) && comparable(text) !== comparable(original) && comparable(shorten(text)) !== comparable(title));
  if (!described || !usable(title) || !usable(shorten(described))) throw new Error(`Missing metadata for NAID ${naId}`);
  const description = shorten(described);
  const controls = (r.variantControlNumbers ?? []).map(n => `${plain(n.type)} ${plain(n.number)}`.trim()).filter(Boolean);
  const resources = links(r, url);
  const meta = {
    title, description, naid: String(naId), level, group, localIdentifier: localIdentifier || undefined,
    controls: list(controls), hierarchy: list(hierarchy), ancestorIds: list(parents.map(p => p.naId)),
    dates: Object.values(recordDates).some(Boolean) ? recordDates : undefined,
    creators: list(creators.names), subjects: list(subjects.names), contributors: list(contributors.names),
    authorityIds: list([...new Set([...creators.ids, ...subjects.ids, ...contributors.ids])]),
    links: resources.objectCount || resources.findingAids ? resources : undefined,
  };
  const prose = [...new Set([nativeTitle, ...otherTitles, ...notes, ...aliases])]
    .filter(t => t && t !== title && t !== description);
  if (sensitive(JSON.stringify(meta)) || prose.some(sensitive)) return { excluded: "sensitive" as const };
  const transcript = transcriptions(r, contributions);
  const data = [...prose, ...transcript].join("\n\n");
  return {
    doc: {
      url, meta: { ...meta, transcriptionCount: transcript.length || undefined },
      body: data ? { filetype: "txt", data_type: "text/plain", data } : undefined,
    },
    nativeTitle: original === nativeTitle, nativeDescription: described === scope,
    shortenedTitle: title !== original, shortenedDescription: description !== described,
  };
}

function counters() {
  return {
    read: 0, duplicates: 0, split: 0, test: 0, access: 0, use: 0, sensitive: 0, recordGroup: 0, collection: 0, series: 0, fileUnit: 0, item: 0,
    nativeTitle: 0, nativeDescription: 0, shortenedTitle: 0, shortenedDescription: 0,
    objects: 0, transcriptions: 0, contributions: 0,
  };
}

function select(files: Member[], sample?: string) {
  if (sample === undefined) return files;
  const requested = new Set(sample.split(","));
  const missing = new Set(requested);
  const selection = files.filter(({ path }) => {
    const dir = path.split("/")[0];
    missing.delete(dir);
    missing.delete(path);
    return requested.has(dir) || requested.has(path);
  });
  if (!selection.length || missing.size) throw new Error(`Invalid NARA_SAMPLE selection: ${[...missing]}`);
  return selection;
}

type Result = ReturnType<typeof document>;
type Row = { record: Description; record_transcription?: Transcript[] };

// NARA can associate the same item with two catalog hierarchies. Only
// combine rows when the identity and the linked material agree.
type Accepted = Extract<Result, { doc: object }>;
function merge(a: Accepted, b: Accepted) {
  const x = a.doc.meta, y = b.doc.meta;
  const union = <T>(p?: T[], q?: T[]) => list([...new Set([...(p ?? []), ...(q ?? [])])]);
  const path = [y.group, ...(y.hierarchy ?? [])].filter(Boolean).join(" / ");
  x.hierarchy = union(x.hierarchy, path ? [path] : []);
  x.ancestorIds = union(x.ancestorIds, y.ancestorIds);
  x.localIdentifier ??= y.localIdentifier;
  x.controls = union(x.controls, y.controls);
  x.creators = union(x.creators, y.creators);
  x.contributors = union(x.contributors, y.contributors);
  x.subjects = union(x.subjects, y.subjects);
  x.authorityIds = union(x.authorityIds, y.authorityIds);
  x.links ??= y.links;
  if (x.links) x.links.findingAids = union(x.links.findingAids, y.links?.findingAids);
  const prose = union(a.doc.body?.data.split("\n\n"), b.doc.body?.data.split("\n\n")) ?? [];
  if (x.description !== y.description) prose.push(y.description);
  if (prose.length) a.doc.body = { filetype: "txt", data_type: "text/plain", data: prose.join("\n\n") };
  return a;
}

export function mapMember(input: Iterable<Row>, variants: Variants, stats = counters(), repeatedIds = new Map<string, string>()) {
  const records = new Map<number | string, Result>();
  const repeated = new Map<number, Result[]>();
  for (const { record, record_transcription } of input) {
    stats.read++;
    stats.contributions += record_transcription?.length ?? 0;
    const result = document(record, variants, record_transcription);
    const id = record.naId;
    const previous = records.get(id);
    if (!previous) records.set(id, result);
    else {
      if (!repeated.has(id)) repeated.set(id, [previous]);
      repeated.get(id)!.push(result);
    }
  }
  for (const [id, matches] of repeated) {
    // Each parent collection can carry the entire set of descriptions
    // for a multi-parent NAID. Remember only these sets across members.
    // Keep restricted identifiers and source text out of checkpoint labels.
    const key = Bun.SHA256.hash(String(id), "hex").slice(0, 32);
    const signature = Bun.SHA256.hash(JSON.stringify(matches.map(m => JSON.stringify(m)).sort()), "hex").slice(0, 32);
    const previous = repeatedIds.get(key);
    if (previous) {
      if (signature !== previous) throw new Error(`Inconsistent catalog paths for NAID ${id}`);
      records.delete(id);
      stats.duplicates += matches.length;
      continue;
    }
    repeatedIds.set(key, signature);
    // A restriction on any representation of the same ID wins.
    const excluded = matches.find(row => !row.doc);
    if (excluded) {
      records.set(id, excluded);
      stats.duplicates += matches.length - 1;
      continue;
    }
    const groups = Map.groupBy(matches as Accepted[], row => {
      const m = row.doc.meta;
      return JSON.stringify([m.level, m.title, m.links?.objectCount, m.links?.firstObjectId, m.transcriptionCount]);
    });
    stats.duplicates += matches.length - groups.size;
    if (groups.size === 1) {
      records.set(id, [...groups.values()][0].reduce(merge));
      continue;
    }
    // Different descriptions sometimes share one NAID in the same file.
    // Keep their evidence separate with stable parent-specific fragments.
    records.delete(id);
    stats.split += groups.size;
    for (const group of groups.values()) {
      const result = group.reduce(merge);
      const { meta } = result.doc;
      const parent = meta.ancestorIds?.at(-1) ?? "root";
      const suffix = Bun.SHA256.hash(JSON.stringify([meta.level, meta.title, meta.hierarchy]), "hex").slice(0, 16);
      result.doc.url += `#parent-${parent}-${suffix}`;
      if (records.has(result.doc.url)) throw new Error(`Unresolved identity for NAID ${id}`);
      records.set(result.doc.url, result);
    }
  }
  return records;
}

async function stream() {
  const { sha256, labels } = JSON.parse(await Bun.stdin.text());
  if (!/^[a-f0-9]{64}$/.test(sha256) || !labels) throw new Error("Invalid STREAM context");
  const sample = process.env.NARA_SAMPLE;
  const limit = sample ? 10_000 : 250_000;
  const mapping = await Promise.all(["stream.ts", "catalog.ts", "source.ts", "Corpusfile"].map(
    file => Bun.file(import.meta.dir + "/" + file).text()));
  const identity = Bun.SHA256.hash(JSON.stringify([snapshot, archives, sample, limit, mapping]), "hex");
  const fresh = /^0+$/.test(sha256);
  if (!fresh && labels["source.identity"] !== identity) throw new Error("Source or mapping changed. Rebuild from empty.");
  const start = fresh ? 0 : Number(labels["source.cursor"]);
  const stats: ReturnType<typeof counters> = fresh ? counters() : JSON.parse(labels["source.counts"]);
  const count = fresh ? 0 : Number(labels["source.files"]);
  const accounted = stats.duplicates + stats.access + stats.use + stats.test + stats.sensitive +
    stats.recordGroup + stats.collection + stats.series + stats.fileUnit + stats.item;
  if (stats.read !== accounted || !Number.isSafeInteger(start) || start < 0 || start > count ||
      Object.entries(counters()).some(([key]) => {
        const value = stats[key as keyof typeof stats];
        return !Number.isSafeInteger(value) || value < 0;
      }) ||
      (!fresh && (!Number.isSafeInteger(count) || count < 1 || labels["source.snapshot"] !== snapshot ||
        labels["source.complete"] !== String(start === count)))) throw new Error("Invalid checkpoint");
  if (!fresh && start === count) return;
  const repeatedIds = new Map<string, string>(fresh ? [] : JSON.parse(labels["source.repeated"]));
  if ([...repeatedIds].some(([k, v]) => !/^[a-f0-9]{32}$/.test(k) || !/^[a-f0-9]{32}$/.test(v))) {
    throw new Error("Invalid repeated NAID checkpoint");
  }
  const files = select(await members("descriptions"), sample);
  if (!fresh && count !== files.length) throw new Error("Changed member count");
  console.error(JSON.stringify({ snapshot, files: files.length, start, sample }));
  const variants = await authorities();
  let cursor = start;
  let checkpoint = stats.read;
  let bytes = 0;
  let output = "";
  for await (const { raw, path } of contents("descriptions", files.slice(start))) {
    const records = mapMember(rows(raw, path), variants, stats, repeatedIds);
    for (const result of records.values()) {
      if (!result.doc) {
        stats[result.excluded]++;
        continue;
      }
      const { doc } = result;
      stats[doc.meta.level as keyof typeof levels]++;
      stats.objects += doc.meta.links?.objectCount ?? 0;
      stats.transcriptions += doc.meta.transcriptionCount ?? 0;
      stats.nativeTitle += Number(result.nativeTitle);
      stats.nativeDescription += Number(result.nativeDescription);
      stats.shortenedTitle += Number(result.shortenedTitle);
      stats.shortenedDescription += Number(result.shortenedDescription);
      output += JSON.stringify(doc) + "\n";
      if (output.length >= 256 * 1024) {
        await Bun.stdout.write(output);
        output = "";
      }
    }
    const file = files[cursor++];
    bytes += file.end - file.start;
    const complete = cursor === files.length;
    if (!complete && stats.read - checkpoint < limit) continue;
    if (output) await Bun.stdout.write(output);
    output = "";
    console.error(JSON.stringify({ cursor, bytes, stats }));
    checkpoint = stats.read;
    bytes = 0;
    await Bun.stdout.write(JSON.stringify({ op: "label", labels: {
      "source.snapshot": snapshot, "source.identity": identity, "source.scope": sample ? "sample" : "full",
      "source.repeated": complete ? "[]" : JSON.stringify([...repeatedIds]),
      "source.files": String(files.length), "source.cursor": String(cursor), "source.complete": String(complete), "source.counts": JSON.stringify(stats),
    } }) + "\n");
    if (!complete) await Bun.stdout.write(JSON.stringify({ op: "flush" }) + "\n");
  }
}

if (import.meta.main) await stream();
