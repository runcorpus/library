import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "../../.scratch/musicbrainz");
export const snapshot = process.env.MUSICBRAINZ_SNAPSHOT ?? "20261226-002605";
export const digest = process.env.MUSICBRAINZ_SHA256 ?? "d1dc8b31acdb7f6ff2de41c3e9483e6696752911ef89c85374fc7dfe649071c0";
if (Boolean(process.env.MUSICBRAINZ_SNAPSHOT) !== Boolean(process.env.MUSICBRAINZ_SHA256))
  throw new Error("Set MUSICBRAINZ_SNAPSHOT and MUSICBRAINZ_SHA256 together");
if (!/^\d{8}-\d{6}$/.test(snapshot) || !/^[a-f0-9]{64}$/.test(digest))
  throw new Error("Expected a MusicBrainz timestamp and core archive SHA-256");

// PostgreSQL COPY text, schema sequence 31. Select columns explicitly.
// Use the same small projection of the unpartitioned export for both indexes.
const tables = {
  area: [14, "id INTEGER PRIMARY KEY, name TEXT", 0, 2],
  artist_credit: [7, "id INTEGER PRIMARY KEY, name TEXT", 0, 1],
  label: [16, "id INTEGER PRIMARY KEY, name TEXT", 0, 2],
  medium_format: [8, "id INTEGER PRIMARY KEY, name TEXT", 0, 1],
  release_status: [6, "id INTEGER PRIMARY KEY, name TEXT", 0, 1],
  release_group_primary_type: [6, "id INTEGER PRIMARY KEY, name TEXT", 0, 1],
  release_group_secondary_type: [6, "id INTEGER PRIMARY KEY, name TEXT", 0, 1],
  release_group: [8, `id INTEGER PRIMARY KEY, gid TEXT NOT NULL, name TEXT,
    credit INTEGER NOT NULL REFERENCES artist_credit, kind INTEGER REFERENCES release_group_primary_type,
    comment TEXT`, 0, 1, 2, 3, 4, 5],
  release_group_secondary_type_join: [3, `parent INTEGER REFERENCES release_group,
    kind INTEGER REFERENCES release_group_secondary_type`, 0, 1],
  release_group_alias: [16, "parent INTEGER REFERENCES release_group, name TEXT", 1, 2],
  release: [14, `id INTEGER PRIMARY KEY, gid TEXT NOT NULL, name TEXT,
    credit INTEGER NOT NULL REFERENCES artist_credit, parent INTEGER NOT NULL REFERENCES release_group,
    status INTEGER REFERENCES release_status, barcode TEXT, comment TEXT`, 0, 1, 2, 3, 4, 5, 9, 10],
  release_alias: [16, "parent INTEGER REFERENCES release, name TEXT", 1, 2],
  medium: [9, `parent INTEGER REFERENCES release, position INTEGER, format INTEGER REFERENCES medium_format`, 1, 2, 3],
  release_label: [5, `parent INTEGER REFERENCES release, label INTEGER REFERENCES label, catalog TEXT`, 1, 2, 3],
  release_country: [5, `parent INTEGER REFERENCES release, country INTEGER REFERENCES area, date TEXT`, 0, 1],
  release_unknown_country: [4, "parent INTEGER REFERENCES release, date TEXT", 0],
} as const;

const escapes: Record<string, string> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\" };
function field(value: string) {
  if (value === "\\N") return null;
  if (!value.includes("\\")) return value;
  return value.replace(/\\(.)/g, (_, code) => {
    if (!(code in escapes)) throw new Error("Unexpected COPY escape " + code);
    return escapes[code];
  });
}

function date([year, month, day]: string[]) {
  if ([year, month, day].every(v => v === "\\N")) return null;
  let value = year === "\\N" ? "????" : year.padStart(4, "0");
  if (month !== "\\N" || day !== "\\N") value += "-" + (month === "\\N" ? "??" : month.padStart(2, "0"));
  if (day !== "\\N") value += "-" + day.padStart(2, "0");
  return value;
}

async function load(db: Database, path: string, table: keyof typeof tables) {
  const [width, schema, ...columns] = tables[table];
  const dated = table === "release_country" || table === "release_unknown_country";
  db.run(`CREATE TABLE ${table} (${schema})`);
  const params = Array(columns.length + Number(dated)).fill("?").join(",");
  const insert = db.prepare(`INSERT INTO ${table} VALUES (${params})`);
  let rest = "";
  let count = 0;
  db.run("BEGIN");
  for await (const chunk of Bun.file(path + "/mbdump/" + table).stream().pipeThrough(new TextDecoderStream("utf-8", { fatal: true }))) {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      const row = line.split("\t");
      if (row.length !== width) throw new Error(`${table} row ${count + 1} has ${row.length} columns, expected ${width}`);
      const values = columns.map(i => field(row[i]));
      if (dated) values.push(date(row.slice(-3)));
      insert.run(...values);
      count++;
    }
  }
  if (rest || !count) throw new Error("Incomplete table " + table);
  insert.finalize();
  db.run("COMMIT");
  console.error(table, count);
  if (schema.includes("parent INTEGER")) db.run(`CREATE INDEX ${table}_parent ON ${table}(parent)`);
  if (table === "release" || table === "release_group")
    db.run(`CREATE UNIQUE INDEX ${table}_gid ON ${table}(gid)`);
}

async function project(path: string, file: string) {
  const timestamp = (await Bun.file(path + "/TIMESTAMP").text()).slice(0, 19).replace(/[:-]/g, "").replace(" ", "-");
  if (timestamp !== snapshot || (await Bun.file(path + "/SCHEMA_SEQUENCE").text()).trim() !== "31")
    throw new Error("Unexpected MusicBrainz timestamp or schema");
  using db = new Database(file, { create: true });
  db.exec("PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-2097152; PRAGMA foreign_keys=OFF");
  for (const table of Object.keys(tables) as (keyof typeof tables)[]) await load(db, path, table);
  const orphan = db.query("PRAGMA foreign_key_check").get();
  if (orphan) throw new Error("Unresolved catalog reference " + JSON.stringify(orphan));
}

async function checksum(path: string) {
  return (await Bun.$`sha256sum ${path}`.text()).split(" ")[0];
}

export async function catalog() {
  const target = root + "/" + snapshot + "-" + digest;
  const file = target + "/catalog.sqlite";
  await mkdir(root, { recursive: true });
  if (await Bun.file(file).exists()) {
    if (await checksum(file) !== await Bun.file(target + "/checksum").text())
      throw new Error("Damaged MusicBrainz projection, remove " + target + " and retry");
  } else {
    const work = await mkdtemp(root + "/extract-");
    try {
      const url = "https://data.metabrainz.org/pub/musicbrainz/data/fullexport/" + snapshot + "/mbdump.tar.bz2";
      const archive = process.env.MUSICBRAINZ_ARCHIVE ?? work + "/mbdump.tar.bz2";
      if (!process.env.MUSICBRAINZ_ARCHIVE)
        await Bun.$`curl -fsSL --retry 5 --retry-all-errors --speed-limit 1024 --speed-time 120 -o ${archive} ${url}`.quiet();
      if (await checksum(archive) !== digest) throw new Error("MusicBrainz archive checksum mismatch");
      const paths = Object.keys(tables).map(name => "mbdump/" + name);
      const decompress = Bun.which("lbzip2") ? "lbzip2 -n 3" : "bzip2";
      await Bun.$`tar -I ${decompress} -xf ${archive} -C ${work} TIMESTAMP SCHEMA_SEQUENCE ${paths}`.quiet();
      if (!process.env.MUSICBRAINZ_ARCHIVE) await rm(archive);
      const out = work + "/projection";
      await mkdir(out);
      await project(work, out + "/catalog.sqlite");
      await Bun.write(out + "/checksum", await checksum(out + "/catalog.sqlite"));
      await rename(out, target);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }
  const db = new Database(file, { readonly: true });
  db.exec("PRAGMA mmap_size=8589934592");
  return db;
}
