import { checkArchive } from "../_lib/archives";
import { download } from "../_lib/common";

const manifest = "https://api.fda.gov/download.json";
const cache = process.env.DRUGSFDA_CACHE ?? ".corpus/drugsfda";

type Partition = { file: string; records: number };
type Release = { export_date: string; total_records: number; partitions: Partition[] };
type Pin = Omit<Release, "partitions"> & { partitions: (Partition & { sha256: string })[] };

function validate(release: Release) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(release.export_date) || !release.partitions.length)
    throw new Error("Invalid Drugs@FDA release");
  const filesSeen = new Set<string>();
  let total = 0;
  for (const { file, records } of release.partitions) {
    const part = /^https:\/\/download\.open\.fda\.gov\/drug\/drugsfda\/drug-drugsfda-(\d+)-of-(\d+)\.json\.zip$/.exec(file);
    if (!part || Number(part[2]) !== release.partitions.length || Number(part[1]) < 1 ||
        Number(part[1]) > release.partitions.length || filesSeen.has(file) ||
        !Number.isSafeInteger(records) || records <= 0)
      throw new Error("Invalid Drugs@FDA partition " + file);
    filesSeen.add(file);
    total += records;
  }
  if (total !== release.total_records) throw new Error("Incomplete Drugs@FDA release");
}

async function read(part: Partition, date: string, bytes: Uint8Array) {
  const files = await new Bun.Archive(bytes).files();
  const json = files.get(part.file.split("/").pop()!.slice(0, -4));
  if (!json || files.size !== 1) throw new Error("Unexpected contents of " + part.file);
  const { meta, results } = await json.json();
  if (meta.last_updated !== date || !Array.isArray(results) || results.length !== part.records)
    throw new Error("Release date or record count mismatch in " + part.file);
  return results;
}

export async function* partitions(pin: Pin) {
  validate(pin);
  for (const part of pin.partitions) {
    if (!/^[a-f0-9]{64}$/.test(part.sha256)) throw new Error("Invalid digest for " + part.file);
    const local = Bun.file(`${cache}/${part.sha256}.zip`);
    const cached = await local.exists();
    if (!cached) console.error("FDA archive required for reconciliation", part.file);
    const bytes = cached ? await local.bytes() : await download(part.file);
    if (Bun.SHA256.hash(bytes, "hex") !== part.sha256)
      throw new Error("Restore the pinned ZIP or pin the new release for " + part.file);
    if (!cached) await Bun.write(local, bytes);
    yield await read(part, pin.export_date, bytes);
  }
}

if (import.meta.main) {
  const release: Release = JSON.parse(new TextDecoder().decode(await download(manifest))).results.drug.drugsfda;
  validate(release);
  const pin: Pin = { export_date: release.export_date, total_records: release.total_records, partitions: [] };
  for (const part of release.partitions) {
    const { file, records } = part;
    const version = [release.export_date, release.total_records, records].join("/");
    const { digest, bytes } = await checkArchive(file.split("/").pop()!, file, version, async data => {
      await read(part, release.export_date, data);
    });
    if (bytes) await Bun.write(`${cache}/${digest}.zip`, bytes);
    pin.partitions.push({ file, records, sha256: digest });
  }
  await Bun.write("release.json", JSON.stringify(pin, null, 2) + "\n");
}
