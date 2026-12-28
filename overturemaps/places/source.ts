import { $ } from "bun";
import { decodeHTML } from "entities";
import { asyncBufferFromFile, parquetMetadataAsync, parquetReadObjects } from "hyparquet";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";

// Review both listings and their release pair together. The changelog
// only describes the transition from this exact predecessor.
export const predecessor = "2026-11-18.0";
export const release = "2026-12-16.0";
export const rows = [6204229, 6262078, 6226025, 6240354, 6212293, 6172918, 6152631, 6160474,
  6146019, 6178470, 6169267, 6195107, 6181232, 6155113, 6169474, 6196722];
const listingHash = "5d57dc4affd9e8cf3603e61fc80f1e24aa4b1c0452c393226124f08af619873b";
const changeHash = "274fbd93510b2e86faacdc2fb7a807d7aee5320af0ffb90edc3d49ff5ddbc1bc";
const bucket = "https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/";
const directory = release + "/theme=places/type=place/";
const retry = ["-fsSL", "--retry", "4", "--retry-all-errors", "--connect-timeout", "20", "--max-time", "900"];
type Part = { key: string; etag: string; size: number };

function checkText(section: string | undefined, hash: string, name: string) {
  const text = decodeHTML((section ?? "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
  if (Bun.SHA256.hash(text, "hex") !== hash) throw Error("Review changed " + name + " before building");
}

export async function manifest() {
  const attribution = await $`curl ${retry} https://docs.overturemaps.org/attribution/`.text();
  checkText(attribution.split("id=places>")[1]?.split("</ul>")[0],
    "06a89cdd30f54fe0d916e847d9853d527e618d47ccc9d664dcde3e7ac5f6fc28", "Places attribution");
  const notice = await $`curl ${retry} https://opensource.foursquare.com/places-notice-txt/`.text();
  checkText(notice.match(/© 2026 Foursquare Labs[\s\S]*?(?=<\/div>)/)?.[0],
    "22f8aacbf8dce24445ef6dc3144bee77a58d0e9ac3849f62d294e988a2e77868", "Foursquare notice");

  const parts = await listing("release/" + directory, listingHash);
  if (parts.length !== rows.length) throw Error("Missing Places partition counts");
  return parts;
}

async function listing(prefix: string, hash: string) {
  const xml = await $`curl ${retry} ${bucket + "?list-type=2&prefix=" + prefix}`.text();
  const pattern = /<Key>([^<]+)<\/Key>.*?<ETag>&quot;([^&]+)&quot;<\/ETag>.*?<Size>(\d+)<\/Size>/g;
  const parts = Array.from(xml.matchAll(pattern), ([, key, etag, size]) => ({ key, etag, size: Number(size) }));
  if (!xml.includes("<IsTruncated>false</IsTruncated>") || !parts.length ||
      !xml.includes("<KeyCount>" + parts.length + "</KeyCount>") ||
      Bun.SHA256.hash(JSON.stringify(parts), "hex") !== hash)
    throw Error("Review changed or incomplete listing " + prefix);
  return parts;
}

export const placeColumns = ["id", "geometry", "names", "addresses", "sources",
  "operating_status", "taxonomy", "basic_category", "confidence", "brand"];

export type ChangeBatch = {
  kind: "added" | "data_changed" | "removed";
  rows: Record<string, unknown>[];
};

export async function* changes(): AsyncGenerator<ChangeBatch> {
  const parts = await listing("changelog/" + directory, changeHash);
  for (const part of parts) {
    const kind = part.key.split("/").at(-2)?.split("=")[1];
    if (kind === "unchanged") continue;
    if (kind !== "added" && kind !== "removed" && kind !== "data_changed")
      throw Error("Unexpected change partition " + part.key);
    const columns = kind === "data_changed" ? ["id", "columns_changed"] : ["id"];
    for await (const rows of readPart(part, undefined, columns)) yield { kind, rows };
  }
}

// Test the ID column first on monthly updates. Only decode the remaining
// columns for groups with requested IDs, and return only matching places.
export type Select = (ids: string[]) => boolean[];
export async function* readPart(part: Part, expected?: number, columns = placeColumns, select?: Select) {
  const scratch = resolve(import.meta.dir, "../../.scratch");
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(resolve(scratch, "places-"));
  const path = dir + "/part.parquet";
  try {
    await $`curl ${retry} -H ${'If-Match: "' + part.etag + '"'} ${bucket + part.key} -o ${path}`.quiet();
    const file = await asyncBufferFromFile(path);
    const metadata = await parquetMetadataAsync(file);
    expected ??= Number(metadata.num_rows);
    if (file.byteLength !== part.size || Number(metadata.num_rows) !== expected)
      throw Error("Incomplete partition " + part.key);
    let start = 0;
    for (const group of metadata.row_groups) {
      const end = start + Number(group.num_rows);
      const read = async (columns: string[]) => {
        const batch = await parquetReadObjects({
          file, metadata, rowStart: start, rowEnd: end, columns,
          compressors: { ZSTD: data => Bun.zstdDecompressSync(data) },
        });
        if (batch.length !== end - start) throw Error("Incomplete row group " + part.key);
        return batch;
      };
      if (select) {
        const ids = (await read(["id"])).map(row => row.id as string);
        const keep = select(ids);
        if (keep.some(Boolean)) {
          const values = await read(columns.filter(name => name !== "id"));
          yield values.flatMap((row, i) => keep[i] ? [{ ...row, id: ids[i] }] : []);
        }
      } else yield await read(columns);
      start = end;
    }
    if (start !== expected) throw Error("Row count mismatch " + part.key);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
