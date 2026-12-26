const manifest = "https://api.fda.gov/download.json";
const cache = process.env.DRUGSFDA_CACHE ?? ".corpus/drugsfda";

type Partition = { file: string; records: number };
type Release = { export_date: string; total_records: number; partitions: Partition[] };
type Pin = Omit<Release, "partitions"> & { partitions: (Partition & { sha256: string })[] };

async function download(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

async function archive(file: string, expected?: string) {
  if (!/^https:\/\/download\.open\.fda\.gov\/drug\/drugsfda\/drug-drugsfda-\d+-of-\d+\.json\.zip$/.test(file)) {
    throw new Error(`Unexpected Drugs@FDA download URL: ${file}`);
  }
  const local = Bun.file(`${cache}/${expected}.zip`);
  const cached = expected && await local.exists();
  const bytes = cached ? await local.bytes() : await (await download(file)).bytes();
  const sha256 = Bun.SHA256.hash(bytes, "hex");
  if (expected && sha256 !== expected) {
    throw new Error(`Expected ${expected} for ${file}. Restore the pinned ZIP or pin the new release.`);
  }
  if (!cached) await Bun.write(`${cache}/${sha256}.zip`, bytes);
  return { bytes, sha256 };
}

export async function* partitions(pin: Pin) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(pin.export_date) || !pin.partitions.length) {
    throw new Error("Invalid Drugs@FDA release");
  }
  const filesSeen = new Set<string>();
  for (const { file, records, sha256 } of pin.partitions) {
    const part = /-(\d+)-of-(\d+)\.json\.zip$/.exec(file);
    if (!part || Number(part[2]) !== pin.partitions.length || Number(part[1]) < 1 ||
        Number(part[1]) > pin.partitions.length || filesSeen.has(file) ||
        !/^[a-f0-9]{64}$/.test(sha256)) {
      throw new Error(`Invalid or incomplete partition set at ${file}`);
    }
    filesSeen.add(file);
    const { bytes } = await archive(file, sha256);
    const files = await new Bun.Archive(bytes).files();
    const json = files.get(file.split("/").pop()!.slice(0, -4));
    if (!json || files.size !== 1) throw new Error(`Unexpected contents of ${file}`);
    const { meta, results } = await json.json();
    if (meta.last_updated !== pin.export_date || !Array.isArray(results) || results.length !== records) {
      throw new Error(`Release date or record count mismatch in ${file}`);
    }
    yield results;
  }
}

if (import.meta.main) {
  const release: Release = (await (await download(manifest)).json()).results.drug.drugsfda;
  const pin: Pin = { export_date: release.export_date, total_records: release.total_records, partitions: [] };
  for (const { file, records } of release.partitions) {
    const { sha256 } = await archive(file);
    pin.partitions.push({ file, records, sha256 });
  }
  let count = 0;
  for await (const rows of partitions(pin)) count += rows.length;
  if (!count || count !== pin.total_records) throw new Error("Incomplete Drugs@FDA release");
  await Bun.write("release.json", JSON.stringify(pin, null, 2) + "\n");
}
