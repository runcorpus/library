import { fromBufferPromise, type Entry } from "yauzl";
import { crc32, gunzipSync } from "node:zlib";
import { join } from "node:path";
import { mkdir, rm, unlink } from "node:fs/promises";
import { directory, zipReader } from "../shared";

export const count = 256;
export const path = (...files: string[]) => join(directory, ...files);
const cache = (file: string) => path("state", file);
type State = { version: string; parts: string[]; sources: Record<string, string> };
export type Plan = { version: string; base?: string; parts: string[] };

export async function readPart(file: string, digest: string) {
  const bytes = Bun.gunzipSync(await Bun.file(file).bytes());
  if (Bun.SHA256.hash(bytes, "hex") !== digest) throw Error("Changed partition " + file);
  return new TextDecoder().decode(bytes).split("\n").filter(Boolean);
}
async function save(file: string, data: Uint8Array<ArrayBuffer>) {
  await Bun.write(file, Bun.gzipSync(data, { level: 1 }));
  return Bun.SHA256.hash(data, "hex");
}

// Each cached line starts with the source quarter or CIK, followed by the
// original row. Keep unchanged parties in the comparison for joint filings.
export function merge(old: string[], incoming: string[], changed: Set<string>) {
  const key = (line: string) => line.slice(0, line.indexOf("\t"));
  // Read only the first (validated, fixed-format) JSON field on untouched rows.
  function accession(line: string) {
    const start = line.indexOf('["') + 2;
    return line.slice(start, line.indexOf('"', start));
  }
  const touched = new Set(incoming.map(accession));
  const delta: string[] = [];
  const kept = old.filter(line => {
    if (!changed.has(key(line))) return true;
    touched.add(accession(line));
    delta.push("-" + line);
    return false;
  });
  for (const line of kept) if (touched.has(accession(line))) delta.push("=" + line);
  for (const line of incoming) delta.push("+" + line);
  // Keep master rows in quarter order for ties on the lowest CIK.
  delta.sort((a, b) => key(a).slice(1).localeCompare(key(b).slice(1)));
  return { current: kept.concat(incoming), delta };
}

export async function prepare(baseline?: string) {
  await mkdir(path("state"), { recursive: true });
  await rm(path("ready.json"), { force: true });
  const state = Bun.file(cache("manifest.json"));
  const prior: State | undefined = baseline && await state.exists() ? await state.json() : undefined;
  const old = prior && prior.version === baseline && prior.parts.length === count &&
    (await Promise.all(prior.parts.map((_, i) => Bun.file(cache(i + ".gz")).exists()))).every(Boolean)
    ? prior : undefined;
  const files: string[] = await Bun.file(path("quarters.json")).json();
  if (!files.length || new Set(files).size !== files.length) throw Error("Invalid quarter list");
  const hash = new Bun.CryptoHasher("sha256");
  const sources: Record<string, string> = Object.create(null);
  const changed = new Set<string>();
  const writers = new Map<number, ReturnType<Bun.BunFile["writer"]>>();
  function row(source: string, accession: string, fields: unknown[]) {
    if (!/^\d{10}-\d{2}-\d{6}$/.test(accession)) throw Error("Invalid accession in " + source);
    const i = crc32(accession) % count;
    if (!writers.has(i)) writers.set(i, Bun.file(path(i + ".tmp")).writer({ highWaterMark: 262144 }));
    writers.get(i)!.write(source + "\t" + JSON.stringify([accession, ...fields]) + "\n");
  }
  for (const file of files) {
    const bytes = await Bun.file(path("indexes", file)).bytes();
    hash.update(bytes);
    // Ignore gzip timestamp changes when SEC repacks an unchanged quarter.
    const index = gunzipSync(bytes);
    sources[file] = Bun.SHA256.hash(index, "hex");
    if (sources[file] === old?.sources[file]) continue;
    changed.add(file);
    const lines = index.toString("latin1").split(/\r?\n/);
    const start = lines.findIndex(line => /^---+$/.test(line));
    if (start < 1 || !lines[start + 1]) throw Error(file);
    for (const line of lines.slice(start + 1)) {
      if (!line) continue;
      const m = /^(\d+)\|(.*)\|([^|]*)\|(\d{4}-\d\d-\d\d)\|edgar\/data\/(\d+)\/(.+)\.txt$/.exec(line);
      if (!m || Number(m[1]) !== Number(m[5])) throw Error(file + ": " + line);
      row(file, m[6], [m[1].padStart(10,"0"), m[2], m[3], m[4]]);
    }
  }

  const bytes = Buffer.from(Bun.mmap(path("submissions.zip")).buffer);
  hash.update(bytes);
  let version = "edgar/1/" + hash.digest("hex");
  if (version === old?.version && !changed.size) {
    const plan = { version, base: version, parts: [] };
    await Bun.write(path("ready.json"), JSON.stringify(plan));
    return plan;
  }
  const zip = await fromBufferPromise(bytes, { autoClose: false });
  const { fingerprint, read } = zipReader<Entry>(bytes, zip);
  const pages = new Map<string, Entry>();
  const issuers: Entry[] = [];
  // A historical page can change even if the issuer profile did not.
  for await (const entry of zip.eachEntry()) {
    const name = entry.fileName;
    if (name === "placeholder.txt") continue;
    if (name in sources) throw Error("Duplicate ZIP member " + name);
    if (/^CIK\d{10}\.json$/.test(name)) issuers.push(entry);
    else if (/^CIK\d{10}-submissions-\d+\.json$/.test(name)) pages.set(name, entry);
    else throw Error(name);
    sources[name] = await fingerprint(entry);
    if (sources[name] !== old?.sources[name]) changed.add(name.slice(0,13));
  }
  if (!issuers.length) throw Error("No issuer profiles");
  if (old) for (const name in old.sources) {
    if (name in sources) continue;
    if (!name.startsWith("CIK")) throw Error("Missing quarter " + name);
    changed.add(name.slice(0,13));
  }
  if (old && !changed.size) version = old.version;
  let submissions = 0;
  for (const entry of issuers) {
    const source = entry.fileName.slice(0,13);
    if (!changed.has(source)) continue;
    const issuer = JSON.parse(await read(entry));
    const cik = source.slice(3);
    if (Number(issuer.cik) !== Number(cik)) throw Error(entry.fileName);
    function write(data: Record<string,string[]>) {
      const n = data.accessionNumber.length;
      // Linked historical page counts can be stale. Use actual accessions.
      if (data.form.length !== n || data.filingDate.length !== n || data.reportDate.length !== n || data.items.length !== n)
        throw Error(entry.fileName + " mismatched columns");
      for (let i = 0; i < n; i++)
        row(source, data.accessionNumber[i], [cik, issuer.name, data.form[i], data.filingDate[i], data.reportDate[i], issuer.tickers, data.items[i]]);
      submissions += n;
    }
    write(issuer.filings.recent);
    // Leave detached pages (including SEC test submissions) out of the join.
    for (const page of issuer.filings.files) {
      const part = pages.get(page.name);
      if (!part || !page.name.startsWith(source + "-")) throw Error(page.name);
      write(JSON.parse(await read(part)));
      pages.delete(page.name);
    }
  }
  if (!old && !submissions) throw Error("Empty submissions");
  console.error({ changedSources: changed.size, submissions });
  const parts: string[] = [], operations: string[] = [];
  // Invalidate before editing. An interrupted preparation cannot be reused.
  await rm(cache("manifest.json"), { force: true });
  for (let i = 0; i < count; i++) {
    const writer = writers.get(i);
    await writer?.end();
    const file = path(i + ".tmp");
    const data = writer ? await Bun.file(file).bytes() : new Uint8Array(0);
    const part = i + ".gz";
    if (old && changed.size) {
      const previous = await readPart(cache(part), old.parts[i]);
      const incoming = new TextDecoder().decode(data).split("\n").filter(Boolean);
      const { current, delta } = merge(previous, incoming, changed);
      parts.push(await save(cache(part), Buffer.from(current.join("\n"))));
      operations.push(await save(path(part), Buffer.from(delta.join("\n"))));
    } else if (!old) parts.push(await save(cache(part), data));
    else parts.push(old.parts[i]);
    if (writer) await unlink(file);
  }
  await Bun.write(state, JSON.stringify({ version, parts, sources }));
  const plan: Plan = { version, base: old?.version, parts: old ? operations : parts };
  await Bun.write(path("ready.json"), JSON.stringify(plan));
  return plan;
}

if (import.meta.main) await prepare(process.env.SEC_BASELINE);
