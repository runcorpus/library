import { Database } from "bun:sqlite";
import { decodeHTMLStrict } from "entities";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { normalizeComparable } from "../../scripts/check-collection";

// ChecklistBank /dataset/317069/import counts include provisionally accepted taxa.
const release = {
  date: "2026-12-18",
  dataset: 317069,
  doi: "10.48580/dh22g",
  digest: "b6489db877fdc778fdb66162c2a5d1383c30cebb1a801fcf64894079d9cf27bf",
  records: 8_503_881,
  species: 2_505_975,
  extinctSpecies: 178_927,
  statuses: {
    accepted: 5_075_747,
    "provisionally accepted": 158_983,
    synonym: 3_113_223,
    "ambiguous synonym": 148_962,
    misapplied: 6_966,
  },
};
const archive = "https://download.checklistbank.org/col/monthly/" + release.date + "_xr_coldp.zip";
const prefix = "https://www.catalogueoflife.org/data/taxon/";
const identity = {
  "source.snapshot": release.date,
  "source.doi": release.doi,
  "source.sha256": release.digest,
  "source.mapping": "col-name-usage-2",
  "source.records": String(release.records),
};

type Usage = {
  id: string; parent: string; status: string; name: string; author: string; rank: string;
  type: string; extinct: string; merged: string; source: string; link: string;
};
type Credit = { id: number; title: string | number; doi?: string };

function plain(value: string) {
  return decodeHTMLStrict(value).replace(/<\/?[a-z][^>]*>/gi, "").replace(/\s+/gu, " ").trim();
}

async function credits(path: string) {
  const metadata = await Bun.$`unzip -p ${path} metadata.yaml`.text();
  const data = Bun.YAML.parse(metadata) as { key: number; doi: string; issued: string; source: Credit[] };
  if (data.key !== release.dataset || data.doi !== release.doi || data.issued !== release.date)
    throw Error("Unexpected ColDP release metadata");
  const sources = new Map<string, Credit>();
  for (const { id, title, doi } of data.source) {
    if (!title || sources.has(String(id))) throw Error("Invalid dataset credit " + id);
    sources.set(String(id), { id, title: plain(String(title)), doi });
  }
  return sources;
}

async function load(db: Database, path: string, sources: Map<string, Credit>) {
  // One unpartitioned export. Keep only the fields needed for joins, in memory.
  db.run(`CREATE TABLE usage (id TEXT PRIMARY KEY, parent, status, name, author, rank,
    type, extinct, merged, source, link) WITHOUT ROWID`);
  db.run("BEGIN");
  const add = db.prepare("INSERT INTO usage VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const statuses = new Map<string, number>();
  let records = 0, species = 0, extinctSpecies = 0, uncredited = 0;
  let header: string[] = [];
  const fields = ["col:ID", "col:parentID", "col:status", "col:scientificName", "col:authorship",
    "col:rank", "col:nameType", "col:extinct", "clb:merged", "col:sourceID", "col:link"];
  let indices: number[] = [];
  function read(line: string) {
    const cells = line.split("\t");
    if (!header.length) {
      header = cells;
      indices = fields.map(field => header.indexOf(field));
      if (indices.includes(-1)) throw Error("Incomplete NameUsage header");
      return;
    }
    const [id, parent, status, name, author, rank, type, extinct, merged, source, link] =
      indices.map(i => cells[i]);
    if (cells.length !== header.length || !id || !name || !rank || !Object.hasOwn(release.statuses, status)
      || !["", "false", "true"].includes(extinct) || !["false", "true"].includes(merged)
      || (source && !sources.has(source))) throw Error("Invalid NameUsage row " + (records + 2) + " " + id);
    // One authorship in COL 2026 contains an empty closing tag.
    const authorship = plain(author.replaceAll("</>", ""));
    add.run(id, parent, status, plain(name), authorship, rank, type, extinct, merged, source, link);
    statuses.set(status, (statuses.get(status) ?? 0) + 1);
    if (!source) uncredited++;
    if (accepted(status) && rank === "species") {
      species++;
      if (extinct === "true") extinctSpecies++;
    }
    if (++records % 1_000_000 === 0) console.error("Read", records, "name usages");
  }

  const input = Bun.spawn(["unzip", "-p", path, "NameUsage.tsv"], { stderr: "inherit" });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let tail = "";
  try {
    for await (const chunk of input.stdout) {
      const lines = (tail + decoder.decode(chunk, { stream: true })).split("\n");
      tail = lines.pop()!;
      for (const line of lines) read(line);
    }
    tail += decoder.decode();
    if (tail) read(tail);
    if (await input.exited) throw Error("NameUsage decompression failed");
    db.run("COMMIT");
  } finally {
    if (input.exitCode === null) input.kill();
  }
  console.error(JSON.stringify({ records, species, extinctSpecies, uncredited, statuses: Object.fromEntries(statuses) }));
  if (records !== release.records || species !== release.species || extinctSpecies !== release.extinctSpecies ||
      Object.entries(release.statuses).some(([key, count]) => statuses.get(key) !== count))
    throw Error("NameUsage inventory differs from the pinned release");
}

function accepted(status: string) {
  return status === "accepted" || status === "provisionally accepted";
}

function sourceLink(value: string) {
  if (!/^https?:\/\//i.test(value)) return;
  const url = URL.parse(value);
  if (!url || url.username || url.password) return;
  if (!url.search) return url.href;
  for (const key of [...url.searchParams.keys()]) {
    if (/^(token|key|api[_-]?key|auth|password|signature|access_token)$/i.test(key)) return;
    if (/^(utm_.*|fbclid|gclid|mc_cid|mc_eid|ref_src|ref_url)$/i.test(key)) url.searchParams.delete(key);
  }
  return url.href;
}

function shorten(text: string) {
  if (text.length <= 255) return text;
  const chars = Array.from(text);
  if (chars.length <= 255) return text;
  const space = chars.lastIndexOf(" ", 254);
  return chars.slice(0, space > 0 ? space : 254).join("") + "…";
}

function mapper(db: Database, sources: Map<string, Credit>) {
  const lookup = db.query<Usage, [string]>("SELECT * FROM usage WHERE id = ?");
  function taxon(id: string) {
    const row = lookup.get(id);
    if (!row || !accepted(row.status)) throw Error("Unresolved taxon " + id);
    return row;
  }

  // Follow parent IDs instead of discarding ranks absent from the flat columns.
  const paths = new Map<string, string[]>();
  function lineage(id: string, depth = 0): string[] {
    if (!id) return [];
    const cached = paths.get(id);
    if (cached) return cached;
    if (depth > 64) throw Error("Cyclic or excessive lineage at " + id);
    const row = taxon(id);
    const path = [...lineage(row.parent, depth + 1), row.rank + " " + row.name];
    paths.set(id, path);
    return path;
  }

  const counts = { titles: 0, descriptions: 0, shortenedTitles: 0, shortenedDescriptions: 0 };
  function document(row: Usage) {
    // For synonyms and misapplications, parentID refers to the target taxon.
    const target = accepted(row.status) ? row : taxon(row.parent);
    const classification = lineage(target.parent);
    const credit = sources.get(row.source);
    const label = row.name + (row.author ? " " + row.author : "");
    const fullTitle = row.type === "identifier" ? "Molecular identifier " + label
      : row.type === "placeholder" ? "Unplaced taxa (" + label + ")" : label;
    const context = classification.filter(item => /^(kingdom|order|family) /.test(item));
    if (!context.length && classification.length) context.push(classification.at(-1)!);
    const relation = row === target ? row.status + " " + row.rank
      : row.rank + " · " + row.status + (row.status === "misapplied" ? " to " : " of ") + target.name;
    const summary = [relation, target.extinct === "true" ? "extinct" : "", ...context].filter(Boolean).join(" · ");
    const title = shorten(fullTitle);
    const description = shorten(summary[0].toUpperCase() + summary.slice(1));
    const comparable = normalizeComparable(title);
    if (!row.name || !comparable || comparable === normalizeComparable(description))
      throw Error("Invalid preview for " + row.id);
    counts.titles++;
    counts.descriptions++;
    if (title !== fullTitle) counts.shortenedTitles++;
    if (description.length < summary.length) counts.shortenedDescriptions++;
    return {
      url: prefix + encodeURIComponent(row.id),
      meta: {
        title, description, id: row.id, rank: row.rank, status: row.status,
        nameType: row.type || undefined,
        fullName: title !== fullTitle ? label : undefined,
        acceptedId: row !== target ? target.id : undefined,
        acceptedName: row !== target ? target.name : undefined,
        acceptedStatus: row !== target ? target.status : undefined,
        parentId: target.parent || undefined,
        classification: classification.length ? classification : undefined,
        extinct: target.extinct ? target.extinct === "true" : undefined,
        merged: row.merged === "true",
        dataset: credit?.title, datasetId: credit?.id, datasetDOI: credit?.doi,
        sourceLink: sourceLink(row.link),
      },
    };
  }
  return { document, counts };
}

// Scan the immutable previous snapshot only when the release pin advances.
// Metadata is flat apart from arrays of strings. Key order can differ on readback.
function fingerprint(meta: object) {
  return Bun.SHA256.hash(JSON.stringify(meta, Object.keys(meta).sort()), "hex");
}

async function previous(sha256: string, records: number) {
  const saved = new Map<string, string>();
  let cursor = "";
  do {
    const args = cursor ? ["--cursor", cursor] : [];
    const page = await Bun.$`corpus scan ${sha256} --meta --limit 4096 --json ${args}`.json();
    for (const { url, meta } of page.items) {
      if (!meta?.id || url !== prefix + encodeURIComponent(meta.id) || saved.has(meta.id))
        throw Error("Invalid base document " + url);
      saved.set(meta.id, fingerprint(meta));
    }
    cursor = page.cursor;
  } while (cursor);
  if (saved.size !== records) throw Error("Incomplete base scan");
  return saved;
}

const checkpoint = 5_000_000;

async function stream(db: Database, sources: Map<string, Credit>, skip: number, saved?: Map<string, string>) {
  const { document, counts } = mapper(db, sources);
  let output = "", emitted = 0, deleted = 0, cursor = skip;
  function label(complete: boolean) {
    const labels = { ...identity, "source.cursor": String(cursor), "source.complete": String(complete) };
    return JSON.stringify({ op: "label", labels }) + "\n";
  }
  const rows = db.query<Usage, [number]>("SELECT * FROM usage ORDER BY id LIMIT -1 OFFSET ?");
  for (const row of rows.iterate(skip)) {
    const doc = document(row);
    if (!saved || saved.get(row.id) !== fingerprint(doc.meta)) {
      output += JSON.stringify(doc) + "\n";
      emitted++;
    }
    saved?.delete(row.id);
    cursor++;
    // For updates, keep replacements and removals together until final seal.
    if (!saved && cursor === checkpoint && cursor < release.records) {
      output += label(false) + JSON.stringify({ op: "flush" }) + "\n";
    }
    if (output.length >= 262144) {
      await Bun.stdout.write(output);
      output = "";
    }
    if (cursor % 500_000 === 0) console.error("Mapped", cursor, "name usages");
  }
  if (cursor !== release.records) throw Error("Incomplete release");
  if (saved) for (const id of saved.keys()) {
    output += JSON.stringify({ op: "delete", url: prefix + encodeURIComponent(id) }) + "\n";
    deleted++;
    if (output.length >= 262144) {
      await Bun.stdout.write(output);
      output = "";
    }
  }
  await Bun.stdout.write(output + label(true));
  console.error(JSON.stringify({ skip, emitted, deleted, ...counts }));
}

async function main() {
  const { sha256, labels } = JSON.parse(await Bun.stdin.text());
  if (!/^[a-f0-9]{64}$/.test(sha256) || !labels) throw Error("Invalid STREAM context");
  let skip = 0, saved: Map<string, string> | undefined;
  if (sha256 !== "0".repeat(64)) {
    const complete = labels["source.complete"] === "true";
    const cursor = labels["source.cursor"];
    if (Object.entries(identity).every(([key, value]) => labels[key] === value)) {
      if (complete && cursor === String(release.records)) return;
      if (labels["source.complete"] !== "false" || cursor !== String(checkpoint))
        throw Error("Unexpected release checkpoint");
      skip = checkpoint;
    } else {
      if (!complete || cursor !== labels["source.records"] || labels["source.mapping"] !== identity["source.mapping"]
        || !(labels["source.snapshot"] < release.date)) throw Error("Incompatible base. Finish the prior release or rebuild.");
      saved = await previous(sha256, Number(cursor));
    }
  }

  const scratch = join(import.meta.dir, "../../.scratch/catalogueoflife");
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(join(scratch, "col-"));
  const db = new Database(":memory:");
  try {
    const path = process.env.COL_ARCHIVE || join(dir, "release.zip");
    if (!process.env.COL_ARCHIVE) {
      await Bun.$`curl -fsSL --retry 4 --retry-all-errors --connect-timeout 30 --speed-time 90 --speed-limit 1024 -o ${path} ${archive}`;
    }
    const hash = new Bun.CryptoHasher("sha256");
    for await (const chunk of Bun.file(path).stream()) hash.update(chunk);
    if (hash.digest("hex") !== release.digest) throw Error("ColDP checksum mismatch");
    const sources = await credits(path);
    await load(db, path, sources);
    await stream(db, sources, skip, saved);
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
}

await main();
