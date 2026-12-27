import { $ } from "bun";
import { rm } from "node:fs/promises";
import { asyncBufferFromFile, parquetReadObjects } from "hyparquet";
import { forms, path, type Filing } from "./inventory";
import { usable } from "./source";

export const revision = "43de32c4c3cd4a56c26757345a4ec6db04fccda0";
const dataset = "TeraflopAI/SEC-EDGAR";
type Shard = { rfilename: string; size: number; lfs: { sha256: string } };
const options = ["-fsSL", "--retry", "5", "--retry-all-errors", "--connect-timeout", "30", "--max-time", "900"];

export async function manifest(): Promise<Shard[]> {
  const url = "https://huggingface.co/api/datasets/" + dataset + "/revision/" + revision + "?blobs=true";
  const listing = await $`curl ${options} ${url}`.json();
  const files = (listing.siblings as Shard[]).filter(f =>
    forms.includes(f.rfilename.split("/")[0]) && f.rfilename.endsWith(".parquet"));
  files.sort((a, b) => a.rfilename < b.rfilename ? -1 : 1);
  if (listing.sha !== revision || files.length !== 1938 || new Set(files.map(f => f.rfilename)).size !== files.length ||
    files.some(f => !/^[a-f0-9]{64}$/.test(f.lfs.sha256) || !(f.size > 0))) throw Error("Incomplete archive manifest");
  return files;
}

export async function readShard(shard: Shard) {
  const tmp = path("partition.parquet");
  const url = "https://huggingface.co/datasets/" + dataset + "/resolve/" + revision + "/" + shard.rfilename;
  try {
    await $`curl ${options} ${url} -o ${tmp}`.quiet();
    if (Bun.file(tmp).size !== shard.size || Bun.SHA256.hash(Bun.mmap(tmp), "hex") !== shard.lfs.sha256)
      throw Error("Archive checksum mismatch " + shard.rfilename);
    return await parquetReadObjects({
      file: await asyncBufferFromFile(tmp),
      columns: ["metadata_accession-number", "metadata_filing-date", "metadata_documents", "text"],
    });
  } finally {
    await rm(tmp, { force: true });
  }
}

// Ambiguous or mismatched rows stay in the SEC fetch queue.
export function archived(f: Filing, row: Record<string, unknown>) {
  if (f.accession.startsWith("9999999997-")) return;
  if (row["metadata_filing-date"] && row["metadata_filing-date"] !== f.filed.replaceAll("-", "")) return;
  if (typeof row.text !== "string" || !usable(row.text)) return;
  let docs;
  try { docs = JSON.parse(String(row.metadata_documents)); } catch { return; }
  if (!Array.isArray(docs) || docs.length !== 1 || docs[0]?.type !== f.form) return;
  if (f.filename && docs[0].filename && f.filename !== docs[0].filename) return;
  return row.text.trim();
}
