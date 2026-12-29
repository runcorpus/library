import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { decodeHTMLStrict } from "entities";
import { normalizeComparable } from "../../scripts/check-collection";
import { Catalog, type Facts } from "./catalog";
import { archive, initial, latestRelease, parts, release, rows, type Part, type Release } from "./release";

const origin = "https://openlibrary.org";
const root = join(import.meta.dir, "../../.scratch/openlibrary");
const mapping = "1";
const kind = { redirects: "redirect", authors: "author", works: "work", editions: "edition" };
type Section = Exclude<Part, "redirects">;
type Raw = Record<string, unknown>;

export function identity(files: Release) {
  return Bun.SHA256.hash(JSON.stringify([mapping, ...parts.map(p => files[p].sha1)]), "hex");
}

function parse(line: string, part: Part) {
  const [type, key, , , json] = line.split("\t");
  const row = JSON.parse(json) as Raw;
  if (type !== "/type/" + kind[part] || !key || key !== row.key)
    throw Error("Inconsistent " + part + " record " + key);
  return { key, row };
}

export async function redirects(catalog: Catalog, path: string) {
  let count = 0, unrelated = 0;
  catalog.db.exec("BEGIN");
  for await (const lines of rows(path)) {
    for (const line of lines) {
      const { key, row } = parse(line, "redirects");
      if (typeof row.location !== "string") throw Error("Invalid redirect " + key);
      count++;
      if (/^\/(authors|works|books)\//.test(key)) catalog.redirect(key, row.location);
      else unrelated++;
    }
    if (count % 100000 < lines.length) catalog.db.exec("COMMIT; BEGIN");
  }
  if (!count) throw Error("Empty redirect dump");
  catalog.finish(1);
  catalog.db.exec("COMMIT");
  console.error({ redirects: count, unrelated });
}

function text(value: unknown): string {
  if (value && typeof value === "object") value = (value as Raw).value;
  if (typeof value === "number") return String(value);
  if (typeof value !== "string") return "";
  let s = value;
  for (let i = 0; i < 5 && s.includes("&"); i++) {
    const decoded = decodeHTMLStrict(s);
    if (decoded === s) break;
    s = decoded;
  }
  return s.replace(/<\/?[a-z][^<>]*>/gi, " ")
    .replace(/\[\[([^\[\]]*?\|)?([^\[\]]+)\]\]/g, "$2")
    .replace(/\{\{[^{}]*\}\}/g, " ").replace(/([\[{])(?=\1)/g, "$1 ")
    .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, "$1")
    .replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim();
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

function strings(...values: unknown[]) {
  return [...new Set(values.flatMap(list).map(text).filter(Boolean))];
}

function useful(s: string) {
  return /[\p{L}\p{N}]/u.test(s) &&
    !/^(?:n\/?a|none|null|undefined|untitled|todo|tbd|placeholder|unknown|[0-9a-f]{8}-[0-9a-f-]{27}|[0-9a-f]{32,64}|[a-z]{0,4}[-_]?\d{4,})$/i.test(s);
}

function shorten(s: string) {
  if (s.length <= 255) return s;
  const chars = Array.from(s);
  if (chars.length <= 255) return s;
  const prefix = chars.slice(0, 254).join("");
  return (chars[254] === " " ? prefix : prefix.replace(/\s+\S*$/, "")).trimEnd() + "…";
}

function stats() {
  return {
    rows: 0, duplicates: 0, emitted: 0, deleted: 0, redirected: 0, unresolved: 0,
    title: { native: 0, derived: 0, missing: 0, shortened: 0 },
    description: { native: 0, derived: 0, missing: 0, shortened: 0 },
  };
}
type Stats = ReturnType<typeof stats>;

function references(raw: unknown, prefix: string, db: Catalog, counts: Stats) {
  const keys = new Set<string>();
  for (const item of list(raw)) {
    const ref = (item as Raw)?.author ?? item;
    const source = typeof ref === "string" ? ref : (ref as Raw)?.key;
    if (typeof source !== "string" || !source.startsWith(prefix)) {
      counts.unresolved++;
      continue;
    }
    const key = db.resolve(source);
    if (source !== key) counts.redirected++;
    keys.add(key.startsWith(prefix) ? key : source);
  }
  return [...keys];
}

function lookup(keys: string[], catalog: Catalog, counts: Stats) {
  const urls: string[] = [], facts: Facts[] = [];
  for (const key of keys) {
    const f = catalog.facts(key);
    if (f) {
      urls.push(origin + key);
      facts.push(f);
    } else counts.unresolved++;
  }
  return { urls, facts };
}

function nonempty<T>(a: T[]) { return a.length ? a : undefined; }
function identifier(key: string) { return key.slice(key.lastIndexOf("/") + 1); }

function document(part: Section, key: string, r: Raw, db: Catalog, counts: Stats) {
  const id = identifier(key);
  const author = part === "authors", edition = part === "editions";
  if (!key.startsWith(edition ? "/books/" : "/" + part + "/") ||
      !/^[a-zA-Z0-9_.:-]+$/.test(id) || id === "." || id === ".." || key.split("/").length !== 3)
    throw Error("Unexpected catalog key " + key);
  const works = edition ? references(r.works, "/works/", db, counts) : [];
  const linked = lookup(works, db, counts);
  let authors = author ? [] : references(r.authors, "/authors/", db, counts);
  if (!authors.length && linked.facts.length === 1)
    authors = linked.facts[0].authors ?? [];
  const credits = lookup(authors, db, counts);
  const names = strings(credits.facts.map(f => f.name));
  const native = text(author ? r.name : r.title);
  const alternatives = strings(r.other_titles, r.alternate_titles, r.alternative_titles, r.translated_titles)
    .filter(t => t !== native);
  const aliases = author
    ? strings(r.alternate_names, r.personal_name, r.fuller_name).filter(t => t !== native)
    : strings(...credits.facts.map(f => f.aliases)).filter(t => !names.includes(t));
  const date = text(edition ? r.publish_date : r.first_publish_date);
  const publishers = strings(r.publishers);
  const statement = text(r.edition_name);
  const format = text(r.physical_format);
  const subtitle = text(r.subtitle);
  const languages = strings(list(r.languages).map(l => (l as Raw)?.key ?? l))
    .map(l => l.replace(/^\/languages\//, ""));
  const isbn = strings(r.isbn_10, r.isbn_13, r.isbn);
  const normalized = strings(isbn.map(s => s.replace(/[\s-]/g, "").toUpperCase()))
    .filter(s => /^(?:\d{9}[\dX]|\d{13})$/.test(s) && !isbn.includes(s));
  const archive = strings(r.ocaid, r.ia, (r.identifiers as Raw)?.internet_archive,
    list(r.source_records).filter(s => typeof s === "string" && s.startsWith("ia:"))
      .map(s => String(s).slice(3))).filter(s => /^[\w][\w.-]*$/.test(s));
  const birth = text(r.birth_date), death = text(r.death_date);
  const citation = [statement, publishers[0], date, format].filter(Boolean).join(", ");
  const by = names.length ? " by " + names[0] + (names.length > 1 ? " et al." : "") : "";
  const label = author ? "Author" : edition ? "Edition" : "Work";
  const alt = author ? aliases.find(useful) : alternatives.find(useful) || linked.facts[0]?.title;
  const fallback = alt || (useful(subtitle) && subtitle) || (isbn[0] ? "Edition with ISBN " + isbn[0] :
    label + by + (citation ? " · " + citation : "") + " (" + id + ")");
  const hasTitle = useful(native);
  const base = hasTitle ? native : native && /\p{N}/u.test(native) ? label + " · " + native : fallback;
  // A matching work keeps the short title. Disambiguate its editions in results.
  const qualifier = edition && linked.facts.some(f => f.title && normalizeComparable(f.title) === normalizeComparable(base))
    ? citation || (isbn[0] && "ISBN " + isbn[0]) || id : "";
  const candidate = qualifier ? base + " · " + qualifier : base;
  const full = useful(shorten(candidate)) ? candidate : label + " (" + id + ")";
  const title = shorten(full);
  const source = text(r.description);
  const details = author
    ? [birth && "Born " + birth, death && "Died " + death, aliases.length && "Also known as " + aliases.join(", ")]
    : [by && label + by, citation, languages.join(", "), isbn[0] && "ISBN " + isbn[0],
       !by && text(r.by_statement), ...strings(r.subjects).slice(0, 3)];
  const facts = details.filter(Boolean).join(" · ");
  const created = text(r.created).slice(0, 10);
  const catalog = "Open Library " + kind[part] + " record " + id +
    (/^\d{4}-\d\d-\d\d$/.test(created) ? ", cataloged " + created : "") + ".";
  const comparison = normalizeComparable(title);
  const different = (s: string) => useful(s) && normalizeComparable(s) !== normalizeComparable(full) &&
    useful(shorten(s)) && normalizeComparable(shorten(s)) !== comparison;
  const original = different(source);
  const summary = original ? source : different(facts) ? facts : different(catalog) ? catalog :
    "Catalog entry for " + kind[part] + " " + id + ".";
  const description = shorten(summary);
  if (!useful(title)) counts.title.missing++;
  if (!useful(description) || normalizeComparable(description) === comparison) counts.description.missing++;
  if (counts.title.missing || counts.description.missing) {
    console.error(counts);
    throw Error("Unresolved metadata for " + key);
  }
  counts.title[hasTitle && !qualifier ? "native" : "derived"]++;
  counts.description[original ? "native" : "derived"]++;
  if (title !== full) counts.title.shortened++;
  if (description !== summary) counts.description.shortened++;
  const meta = {
    id, kind: kind[part], title, description,
    full_title: native && title !== native ? native : undefined,
    alternate_titles: nonempty(alternatives), subtitle: subtitle || undefined,
    authors: nonempty(names), aliases: nonempty(aliases),
    author_ids: nonempty(authors.map(identifier)), author_urls: nonempty(credits.urls),
    work_ids: nonempty(works.map(identifier)), work_urls: nonempty(linked.urls),
    date: date || undefined, birth_date: birth || undefined, death_date: death || undefined,
    publishers: nonempty(publishers), languages: nonempty(languages),
    edition: statement || undefined, format: format || undefined,
    isbn: nonempty([...isbn, ...normalized]), archive_ids: nonempty(archive),
    archive_urls: nonempty(archive.map(s => "https://archive.org/details/" + s)),
  };
  const joinFacts = author ? { name: hasTitle ? native : alt, aliases: nonempty(aliases) }
    : edition ? undefined : { title: hasTitle ? native : alt, authors: nonempty(authors) };
  return { json: JSON.stringify({ url: origin + key, meta }), joinFacts };
}

type Context = { sha256: string; labels: Record<string, string> };
type Emit = (line: string) => void | Promise<void>;
const checkpointSize = 2_000_000;

async function processPart(path: string, part: Section, db: Catalog, previous: Catalog | undefined,
    skip: number, emit: Emit, checkpoint: (offset: number) => Promise<void>) {
  const counts = stats();
  const cached = Math.min(skip, db.offset(part));
  db.db.exec("BEGIN");
  for await (const lines of rows(path)) {
    for (const line of lines) {
      if (++counts.rows <= cached) continue;
      const { key, row } = parse(line, part);
      const { json, joinFacts } = document(part, key, row, db, counts);
      const digest = new Bun.CryptoHasher("sha256").update(json).digest();
      if (!db.record(key, counts.rows, digest, joinFacts)) counts.duplicates++;
      else if (counts.rows > skip && (!previous || previous.changed(key, digest))) {
        const drain = emit(json);
        if (drain) await drain;
        counts.emitted++;
      }
      if (counts.rows % 50000 === 0) {
        db.save(part, counts.rows);
        db.db.exec("COMMIT; BEGIN");
        if (counts.rows > skip && counts.rows % checkpointSize === 0) {
          console.error(part, counts.rows, "rows at", new Date().toISOString(), JSON.stringify({ skip, ...counts }));
          await checkpoint(counts.rows);
        }
      }
    }
  }
  if (!counts.rows || counts.rows < skip) throw Error("Incomplete " + part);
  db.finish(parts.indexOf(part) + 1);
  db.db.exec("COMMIT");
  if (previous) {
    for (const key of db.removed(previous, part)) {
      await emit(JSON.stringify({ op: "delete", url: origin + key }));
      counts.deleted++;
    }
  }
  console.error(part, JSON.stringify({ skip, ...counts }));
}

// A cache is disposable. Reconstruct missing joins and prior fingerprints
// from the pinned releases, suppressing all already checkpointed operations.
export async function sync(context: Context, date: string, emit: Emit,
    folder = root, getRelease = release, getFile = archive) {
  const labels = /^0{64}$/.test(context.sha256) ? {} : context.labels;
  const base = labels["source.date"] || "";
  const cursor = labels["source.cursor"] || "";
  const [section, offset] = cursor.split(":").map(Number);
  // Resolve "latest" only between completed releases. A checkpoint always
  // belongs to a specific dated export, even after a newer one appears.
  if (date === "latest" && cursor) date = labels["source.target"];
  if (date === "latest" && !base) throw Error("Refresh needs an existing Open Library snapshot");
  let files: Release;
  if (date === "latest") {
    ({ date, files } = await latestRelease());
    console.error("Open Library release", date);
  } else {
    files = await getRelease(date);
  }
  const pin = identity(files);
  if (base && base > date) throw Error("Refusing to roll back Open Library");
  if (cursor && (labels["source.target"] !== date || labels["source.pin"] !== pin ||
      !/^[1-3]:\d+$/.test(cursor))) throw Error("Resume the pinned Open Library release first");
  if (base === date && !cursor) {
    if (labels["source.pin"] !== pin) throw Error("Completed release has changed");
    return;
  }
  if (!/^0{64}$/.test(context.sha256) && !base && !cursor)
    throw Error("Missing Open Library checkpoint");
  const previousPin = cursor ? labels["source.previous"] : labels["source.pin"];
  const previousFiles = base ? await getRelease(base) : undefined;
  if (previousFiles && previousPin !== identity(previousFiles)) throw Error("Base release has changed");

  async function apply(target: string, manifest: Release, rebuild: boolean, previous?: Catalog) {
    const dir = join(folder, target);
    const db = new Catalog(dir, identity(manifest));
    try {
      if (db.complete < 1) {
        const path = await getFile(dir, target, "redirects", manifest.redirects);
        await redirects(db, path);
        unlinkSync(path);
      }
      for (const [i, part] of parts.entries()) {
        if (part === "redirects") continue;
        const done = rebuild || (!!cursor && i < section);
        if (done && db.complete > i) continue;
        const path = await getFile(dir, target, part, manifest[part]);
        const resume = cursor && i === section && !rebuild ? offset : 0;
        const checkpoint = async (index: number, row: number) => {
          if (done) return;
          const end = index === parts.length;
          await emit(JSON.stringify({ op: "label", labels: {
            "source.date": end ? date : base, "source.pin": pin,
            "source.target": end ? "" : date, "source.previous": end ? "" : previousPin || "",
            "source.cursor": end ? "" : index + ":" + row,
          }}));
          await emit(JSON.stringify({ op: "flush" }));
        };
        await processPart(path, part, db, previous, resume, done ? () => {} : emit, n => checkpoint(i, n));
        await checkpoint(i + 1, 0);
        unlinkSync(path);
      }
      return db;
    } catch (error) {
      db.db.close();
      throw error;
    }
  }

  const old = previousFiles ? await apply(base, previousFiles, true) : undefined;
  try {
    (await apply(date, files, false, old)).db.close();
  } finally {
    old?.db.close();
  }
}

if (import.meta.main) {
  const context = JSON.parse(await Bun.stdin.text()) as Context;
  const date = process.env.OPENLIBRARY_DATE || context.labels?.["source.target"] ||
    context.labels?.["source.date"] || initial;
  // Await the pipe when the daemon is merging. An unbounded writer can
  // otherwise queue millions of records ahead of the durable checkpoint.
  let buffer = "";
  async function drain() {
    await Bun.stdout.write(buffer);
    buffer = "";
  }
  await sync(context, date, line => {
    buffer += line + "\n";
    if (buffer.length >= 256 * 1024 || line === '{"op":"flush"}') return drain();
  });
  if (buffer) await drain();
}
