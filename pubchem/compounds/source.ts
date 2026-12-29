import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createGunzip } from "node:zlib";
import { pipeline } from "node:stream/promises";

const origin = "https://ftp.ncbi.nlm.nih.gov/pubchem/Compound/Extras/";
const root = resolve(import.meta.dir, "../../.scratch/pubchem");
const columns = { Date: 2, Title: 2, IUPAC: 2, "Synonym-filtered": 2, Mass: 4,
  SMILES: 2, "InChI-Key": 3, XLogP: 3 };
export type Table = keyof typeof columns;
export type Release = { date: string; count: number; md5: Record<Table, string> };

// The publisher replaces all tables in place. Append pins in date order and
// retain the previous verified files to compare successive releases.
export const releases: Release[] = [{
  date: "2026-12-27", count: 125095401,
  md5: {
    Date: "3ea954e89caaa91f1e394f09e489ffea",
    Title: "128566b7803b6f716cbe75ec62a1a86b",
    IUPAC: "22a26c7ccc6331a46440f171f0ad35c1",
    "Synonym-filtered": "f80fbba213e64f6af4c11c759cc0b4ec",
    Mass: "ba38ef1ff2f8b45ec1cf8e4bbe8f405c",
    SMILES: "dd52735ffba5eaa803633c60f517a594",
    "InChI-Key": "029d908bf5016018b8a28a512c1a7892",
    XLogP: "d72cf579dfb4482917528e79030e589b",
  },
}];

async function verify(path: string, expected: string) {
  const hash = createHash("md5");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (hash.digest("hex") !== expected) throw Error(`PubChem checksum mismatch for ${path}`);
}

export async function prepare(release: Release, download: boolean) {
  const dir = join(root, release.date);
  await mkdir(dir, { recursive: true });
  for (const name of Object.keys(columns) as Table[]) {
    const file = `CID-${name}.gz`;
    const path = join(dir, file);
    if (await Bun.file(path).exists()) {
      await verify(path, release.md5[name]);
      continue;
    }
    if (!download) throw Error(`Restore verified ${path} to compare releases`);
    const tmp = path + ".part";
    try {
      console.error(`Fetching ${file} for ${release.date}`);
      const proc = Bun.spawn(["curl", "-fsSL", "--retry", "4", "--retry-all-errors",
        "--connect-timeout", "30", "--speed-time", "120", "--speed-limit", "1024",
        "-o", tmp, origin + file], { stdout: "ignore", stderr: "inherit" });
      if (await proc.exited !== 0) throw Error(`Failed to download ${file}`);
      await verify(tmp, release.md5[name]);
      await rename(tmp, path);
    } finally {
      await rm(tmp, { force: true });
    }
  }
  return dir;
}

type Row = { cid: number; fields: string[] };

async function* rows(dir: string, table: Table): AsyncGenerator<Row> {
  const source = createReadStream(join(dir, `CID-${table}.gz`));
  const unzip = createGunzip({ chunkSize: 256 * 1024 });
  const done = pipeline(source, unzip);
  // Forward read failures through the iterator and observe pipeline completion at EOF.
  done.catch(() => {});
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let tail = "", last = 0;
  try {
    for await (const chunk of unzip) {
      const lines = (tail + decoder.decode(chunk, { stream: true })).split("\n");
      tail = lines.pop()!;
      for (const line of lines) {
        const fields = line.split("\t");
        const cid = Number(fields[0]);
        if (!Number.isSafeInteger(cid) || cid <= 0 || cid < last ||
            (cid === last && table !== "Synonym-filtered") || fields.length !== columns[table])
          throw Error(`Invalid or unordered ${table} row at CID ${cid} after ${last}`);
        last = cid;
        yield { cid, fields };
      }
    }
    await done;
    if (tail || decoder.decode()) throw Error(`Truncated ${table} row after CID ${last}`);
  } finally {
    unzip.destroy();
    source.destroy();
  }
}

export type Compound = { cid: number; synonyms: string[] } & Partial<Record<Exclude<Table, "Synonym-filtered" | "Date">, string[]>>;

// Keep one lookahead per table. Missing properties must never shift the join.
export async function* compounds(dir: string, count: number) {
  const tables = (Object.keys(columns) as Table[]).filter(name => name !== "Date").map(name =>
    ({ name, input: rows(dir, name), next: undefined as Row | undefined }));
  let seen = 0;
  try {
    for await (const { cid } of rows(dir, "Date")) {
      const compound: Compound = { cid, synonyms: [] };
      for (const table of tables) {
        const { name, input } = table;
        table.next ??= (await input.next()).value;
        if (table.next && table.next.cid < cid) throw Error(`Non-live CID ${table.next.cid} in ${name}`);
        while (table.next?.cid === cid) {
          if (name === "Synonym-filtered") compound.synonyms.push(table.next.fields[1]);
          else compound[name] = table.next.fields;
          table.next = (await input.next()).value;
        }
      }
      seen++;
      yield compound;
    }
    for (const { name, next } of tables) if (next) throw Error(`Trailing CID ${next.cid} in ${name}`);
    if (seen !== count) throw Error(`Expected ${count} live CIDs, read ${seen}`);
  } finally {
    await Promise.all(tables.map(table => table.input.return(undefined)));
  }
}
