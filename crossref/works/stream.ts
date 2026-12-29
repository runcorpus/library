import { decodeHTMLStrict } from "entities";
import { brotliCompressSync, constants, gunzipSync } from "node:zlib";
import { basename } from "node:path";
import { fileCount, files, inventory } from "./source";

type Row = Record<string, unknown>;
type Context = { sha256: string; labels: Record<string, string> };
const mapping = "works-v1";
// The last numbered file is short. It occurs earlier in lexicographic
// torrent order, so cursors beyond it must account for the missing rows.
const shortFileIndex = 28788;
const shortFileRows = 1204;
const fileRows = 5000;
export const checkpointFiles = 20;
const placeholder = /^(?:n\/a|na|none|null|undefined|untitled|no title|title not available|unknown|todo|tbd|placeholder|[a-z]{0,4}[-_]?\d+|[0-9a-f]{8}-[0-9a-f-]{27}|[0-9a-f]{32,64}|10\.\d+\/.+)$/i;

function plain(value: unknown): string {
  if (typeof value !== "string") return "";
  let s = value;
  for (let i = 0; i < 3 && s.includes("&"); i++) {
    const decoded = decodeHTMLStrict(s);
    if (decoded === s) break;
    s = decoded;
  }
  return s.replace(/<\/?[a-z][\w:.-]*(?:\s[^<>]*)?\/?>/gi, " ")
    .replace(/\[\[([^\]]*)\]\]/g, "$1").replace(/\{\{([^}]*)\}\}/g, "$1")
    .replace(/[\s\u0000-\u001f\u007f-\u009f\u200b]+/g, " ").trim();
}

function comparable(s: string) {
  return s.normalize("NFKC").toLowerCase().replace(/[\u2026.!?'"\x60()[\]{}:;,/\\|_–—-]+/g, " ")
    .replace(/\s+/g, " ").trim();
}

function display(value: string) {
  if (value.length > 255) {
    const points = Array.from(value);
    if (points.length > 255) {
      const cut = points.slice(0, 255).lastIndexOf(" ");
      value = points.slice(0, cut > 0 ? cut : 254).join("") + "…";
    }
  }
  return placeholder.test(value) || /^ENCSR\d{3}[a-z]{3}$/i.test(value) || !/[\p{L}\p{N}]/u.test(value) ||
    /<\/?[a-z][^<>]*>|&(?:[a-z]+|#\d+|#x[0-9a-f]+);|\[\[|\{\{/i.test(value) ? "" : value;
}

export function identity(raw: unknown) {
  if (typeof raw !== "string") throw Error("Missing Crossref DOI");
  let doi = raw.trim().replace(/^doi:\s*/i, "");
  // Read resolver paths before URL parsing can remove a literal /./ or /../.
  const resolver = /^https?:\/\/(?:dx\.)?doi\.org\/([^?#]*)/i.exec(doi);
  if (resolver) doi = decodeURIComponent(resolver[1]);
  doi = doi.toLowerCase();
  if (!/^10\.\d+(?:\.\d+)*\/.+$/u.test(doi)) throw Error(`Invalid DOI: ${raw}`);
  // A literal #, ? or % in a deposited suffix is part of the identifier.
  const parts = doi.split("/");
  let path = parts.map(encodeURIComponent).join("/");
  if (parts.some(part => part === "." || part === "..")) {
    const suffix = encodeURIComponent(doi.slice(parts[0].length + 1));
    path = suffix === "." || suffix === ".." ? encodeURIComponent(doi) : parts[0] + "/" + suffix;
  }
  const url = "https://doi.org/" + path;
  if (new URL(url).pathname !== "/" + path) throw Error(`Ambiguous DOI path: ${doi}`);
  return { doi, url };
}

function rows(value: unknown): Row[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw Error("Expected Crossref array");
  return value;
}

function strings(value: unknown) {
  return (Array.isArray(value) ? value : [value]).map(plain).filter(Boolean);
}

function list<T>(values: T[]) {
  return values.length ? values : undefined;
}

function fields(row: Row, keys: string[]) {
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = key === "DOI" ? String(row[key] ?? "").trim() : plain(row[key]);
    if (value) out[key] = value;
  }
  return out;
}

function countField(value: unknown) {
  if (value == null) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw Error("Invalid Crossref count");
  return value;
}

function date(value: unknown) {
  const parts = (value as { "date-parts"?: number[][] })?.["date-parts"]?.[0];
  return parts?.map((part, i) => String(part).padStart(i ? 2 : 4, "0")).join("-") || undefined;
}

function ids(row: Row) {
  return list(rows(row.id).map(id => fields(id, ["id", "id-type"])));
}

function people(value: unknown) {
  return list(rows(value).map(a => ({
    ...fields(a, ["name", "family", "given", "suffix", "ORCID"]),
    affiliation: list(rows(a.affiliation).map(org => ({
      ...fields(org, ["name", "place", "country", "acronym"]), id: ids(org),
    }))),
  })));
}

function funder(f: Row) {
  return { ...fields(f, ["name", "DOI"]), id: ids(f), award: list(strings(f.award)),
    grants: list(rows(f["award-info"]).map(a => ({
      numbers: list(strings(a["award-number"])), ...fields(a, ["award-uri", "award-doi"]), id: ids(a),
    }))) };
}

function updates(value: unknown) {
  return list(rows(value).map(u => ({
    ...fields(u, ["DOI", "label", "type", "source", "record-id"]), date: date(u.updated),
    url: u.DOI ? identity(u.DOI).url : undefined,
  })));
}

const citation = ["DOI", "author", "article-title", "journal-title", "series-title", "volume-title",
  "year", "volume", "issue", "first-page", "edition", "ISBN", "ISSN", "unstructured", "type"];

// In this deposit, reference strings contain abstracts, sometimes split
// across multiple entries. Keep even the continuation keys, but extract
// only identifiers and the leading author (year) title from the strings.
function annotatedReference(row: Row) {
  const ref = fields(row, citation);
  const text = ref.unstructured ?? "";
  delete ref.unstructured;
  const link = text.match(/https?:\/\/(?:dx\.)?doi\.org\/10\.\d+\/[^\s,]+/i)
    ?? text.match(/https?:\/\/\S+?(?=,? |$)/i);
  const pmc = text.match(/\bPMC\d+\b/);
  const arxiv = text.match(/\barXiv:\s*\d{4}\.\d{4,5}(?:v\d+)?\b/i);
  const heading = text.match(/^\p{L}[^()]+ \(\d{4}\) .{1,512}?[.?!](?: |$)/u);
  if (link) ref.url = link[0];
  if (pmc) ref.pmc = pmc[0];
  if (arxiv) ref.arxiv = arxiv[0];
  if (heading) ref.citation = heading[0].trim();
  else if (/^ref\d+$/.test(String(row.key))) {
    // Undated citations can end with a language, date or resource URL.
    const prefix = text.split(/(?<=[.?!]) (?=\d{4}\b|[a-z]{2,3}(?:,|$)|https?:\/\/)/, 1)[0];
    const title = prefix.match(/^.{1,512}?[.?!](?: |$)/u);
    if (prefix !== text && prefix.length <= 512) ref.citation = prefix;
    else if (title) ref.citation = title[0].trim();
  }
  return { ...fields(row, ["key"]), ...ref };
}

export function document(work: Row) {
  const { doi, url } = identity(work.DOI);
  const projects = rows(work.project);
  const titles = [...strings(work.title), ...projects.flatMap(p => rows(p["project-title"]).map(t => plain(t.title)).filter(Boolean))];
  const container = strings(work["container-title"]);
  const authors = people(work.author);
  const first = rows(work.author)[0];
  const author = first && (plain(first.name) || [plain(first.given), plain(first.family)].filter(Boolean).join(" "));
  const publisher = plain(work.publisher);
  const published = date(work.published) ?? date(work.issued);
  const type = plain(work.type) || "work";
  const kind = type[0].toUpperCase() + type.slice(1).replaceAll("-", " ");
  const details = [container[0], published, work.volume && "vol. " + plain(work.volume),
    work.issue && "no. " + plain(work.issue), work.page && "pp. " + plain(work.page), publisher].filter(Boolean);
  const native = titles.map(display).find(Boolean);
  const doiLabel = "DOI " + url.slice("https://doi.org/".length);
  const title = native || display([kind, container[0] || publisher, published, doiLabel].filter(Boolean).join(" · "))
    || display(kind + " · " + doiLabel);
  const byline = author ? " by " + author + (authors!.length > 1 ? " et al." : "") : "";
  const descriptionSource = plain(work.description);
  const candidates = [descriptionSource, byline || details.length ? [kind + byline, ...details].join(" · ") : "",
    [publisher, "Crossref " + doiLabel].filter(Boolean).join(" · ")];
  const chosen = candidates.findIndex(s => {
    const text = display(s);
    return text && comparable(s) !== comparable(title) && comparable(text) !== comparable(title) &&
      !titles.some(t => comparable(s) === comparable(t));
  });
  if (!title || chosen < 0) throw Error(`Insufficient facts for ${doi}`);
  const description = display(candidates[chosen]);
  const relations = Object.entries((work.relation ?? {}) as Row).flatMap(([type, values]) =>
    rows(values).map(v => ({ type, ...fields(v, ["id", "id-type"]) })));
  const meta = {
    title, description, doi, type,
    titles: list(titles.filter(t => t !== title)), subtitle: list(strings(work.subtitle)),
    original: list(strings(work["original-title"])), short_title: list(strings(work["short-title"])),
    authors, editors: people(work.editor), publisher: publisher || undefined,
    venue: list(container), short_venue: list(strings(work["short-container-title"])),
    ...fields(work, ["volume", "issue", "page", "article-number", "language", "edition-number", "award"]),
    published, issued: date(work.issued), print: date(work["published-print"]), online: date(work["published-online"]),
    other: date(work["published-other"]), posted: date(work.posted), award_start: date(work["award-start"]),
    issn: list(strings(work.ISSN)), isbn: list(strings(work.ISBN)), identifiers: list(strings(work["alternative-id"])),
    aliases: list(strings(work.aliases)), funders: list(rows(work.funder).map(funder)),
    projects: list(projects.map(p => ({ investigators: people(p.investigator),
      funding: list(rows(p.funding).map(f => ({ ...fields(f, ["type"]), ...funder(f.funder as Row) }))) }))),
    citations: countField(work["is-referenced-by-count"]),
    reference_count: countField(work["reference-count"] ?? work["references-count"]),
    references: list(rows(work.reference).map(doi === "10.21203/rs.3.rs-6515465/v1"
      ? annotatedReference : r => fields(r, citation))),
    update_to: updates(work["update-to"]), updated_by: updates(work["updated-by"]), relations: list(relations),
  };
  return { record: { url, meta }, nativeTitle: Boolean(native), nativeDescription: chosen === 0 };
}

function compressedJson(value: unknown) {
  return brotliCompressSync(Buffer.from(JSON.stringify(value)), {
    params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
  }).toString("base64");
}

// V1 admits at most 1 MiB of metadata. References are stored but not
// indexed. For unusually large bibliographies store the same allowlisted
// data as UTF-8 JSON, compressed with Brotli and encoded as Base64.
export function serialize(record: ReturnType<typeof document>["record"]) {
  const json = JSON.stringify(record);
  const max = 1024 * 1024;
  if (json.length <= max / 3 || Buffer.byteLength(json) <= max) return json;
  const { references, ...rest } = record.meta;
  if (Buffer.byteLength(JSON.stringify(record.meta)) <= max) return json;
  if (references?.length) {
    const meta = { ...rest, references_brotli_base64: compressedJson(references) };
    if (Buffer.byteLength(JSON.stringify(meta)) <= max)
      return JSON.stringify({ url: record.url, meta });

    // Group like fields for better compression. fields() discards empty
    // strings, so they unambiguously represent absent values here.
    const keys = new Set(references.flatMap(r => Object.keys(r)));
    const columns = Object.fromEntries(Array.from(keys, k => [k, references.map(r => r[k] ?? "")]));
    const columnar = { ...rest, references_columns_brotli_base64: compressedJson(columns) };
    if (Buffer.byteLength(JSON.stringify(columnar)) <= max)
      return JSON.stringify({ url: record.url, meta: columnar });
  }
  // A deposit may repeat an entire institution list under every author.
  // Keep its first occurrence searchable and point back to it by position.
  if (rest.authors) {
    const first = new Map<string, number>();
    const authors = rest.authors.map(({ affiliation, ...person }, i) => {
      if (!affiliation) return person;
      const key = JSON.stringify(affiliation);
      const position = first.get(key);
      if (position) return { ...person, affiliation_from: position };
      first.set(key, i + 1);
      return { ...person, affiliation };
    });
    const meta = { ...rest, authors, references };
    if (Buffer.byteLength(JSON.stringify(meta)) <= max)
      return JSON.stringify({ url: record.url, meta });
  }
  throw Error(`Metadata exceeds 1 MiB for ${record.meta.doi} after lossless compression`);
}

export async function stream({ sha256, labels }: Context, load = files, end = fileCount) {
  const fresh = sha256 === "0".repeat(64);
  const saved = (key: string) => fresh ? 0 : Number(labels["source." + key]);
  let cursor = saved("cursor"), count = saved("rows");
  let nativeTitles = saved("native_titles"), nativeDescriptions = saved("native_descriptions");
  if (!/^[a-f0-9]{64}$/.test(sha256) || (!fresh && (
    labels["source.inventory"] !== inventory || labels["source.mapping"] !== mapping ||
    labels["source.release"] !== "2026-03" || labels["source.complete"] !== String(cursor === end) ||
    ![cursor, count, nativeTitles, nativeDescriptions].every(v => Number.isSafeInteger(v) && v >= 0) ||
    cursor < 1 || cursor > end || labels["source.files"] !== String(end) ||
    (end === fileCount && count !== cursor * fileRows - (cursor > shortFileIndex ? fileRows - shortFileRows : 0)) ||
    count < cursor || count > cursor * fileRows ||
    nativeTitles > count || nativeDescriptions > count
  ))) throw Error("Incompatible Crossref checkpoint");
  if (cursor === end) return;

  // A saved one-file checkpoint may fall anywhere in manifest order.
  const start = cursor;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for await (const path of load(cursor, end)) {
    const data = gunzipSync(await Bun.file(path).bytes());
    let offset = 0, rows = 0, output = "";
    while (offset < data.length) {
      const newline = data.indexOf(10, offset);
      const line = data.subarray(offset, newline < 0 ? data.length : newline);
      offset += line.length + 1;
      let result;
      try {
        result = document(JSON.parse(decoder.decode(line)));
      } catch (cause) {
        throw Error(`Invalid work at ${basename(path)}:${rows + 1}`, { cause });
      }
      const { record, nativeTitle, nativeDescription } = result;
      output += serialize(record) + "\n";
      rows++;
      if (nativeTitle) nativeTitles++;
      if (nativeDescription) nativeDescriptions++;
      if (output.length >= 512000) {
        await Bun.stdout.write(output);
        output = "";
      }
    }
    if (rows !== (basename(path) === "35907.jsonl.gz" ? shortFileRows : fileRows))
      throw Error(`Unexpected row count in ${basename(path)}: ${rows}`);
    cursor++;
    count += rows;
    const complete = cursor === end;
    if (complete || (cursor - start) % checkpointFiles === 0) {
      const checkpoint = {
        "source.inventory": inventory, "source.release": "2026-03", "source.mapping": mapping,
        "source.files": String(end), "source.cursor": String(cursor), "source.rows": String(count),
        "source.complete": String(complete),
        "source.native_titles": String(nativeTitles), "source.native_descriptions": String(nativeDescriptions),
      };
      output += JSON.stringify({ op: "label", labels: checkpoint }) + "\n";
      if (!complete) output += JSON.stringify({ op: "flush" }) + "\n";
    }
    await Bun.stdout.write(output);
    console.error(`Crossref: ${cursor}/${end} files, ${count} rows, ${basename(path)}`);
  }
  if (cursor !== end) throw Error("Incomplete Crossref file stream");
}

if (import.meta.main) await stream(JSON.parse(await Bun.stdin.text()));
