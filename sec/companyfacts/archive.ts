import { fromBufferPromise, type Entry } from "yauzl";
import { directory, zipReader } from "../shared";
import { join } from "node:path";

// The submissions ZIP has over a million members. Index only the issuer
// profiles we need and inflate one issuer at a time.
export async function archive(path: string, wanted?: Set<string>) {
  const bytes = Buffer.from(Bun.mmap(path).buffer);
  const zip = await fromBufferPromise(bytes, { autoClose: false });
  const { read, fingerprint } = zipReader<Entry>(bytes, zip);
  const entries = new Map<string, Entry>();
  for await (const entry of zip.eachEntry()) {
    const cik = /^CIK(\d{10})\.json$/.exec(entry.fileName)?.[1];
    if (wanted && (!cik || !wanted.has(cik))) continue;
    if (!cik || entries.has(cik)) throw Error("Unexpected ZIP member: " + entry.fileName);
    entries.set(cik, entry);
  }
  if (!entries.size) throw Error("Empty archive: " + path);
  return {
    async fingerprint(cik: string) {
      const entry = entries.get(cik);
      return entry ? fingerprint(entry) : "";
    },
    entries,
    async read(cik: string) {
      const entry = entries.get(cik);
      return entry && read(entry);
    },
  };
}

export async function sources(directory: string) {
  const facts = await archive(join(directory, "companyfacts.zip"));
  const submissions = await archive(join(directory, "submissions.zip"), new Set(facts.entries.keys()));
  return { facts, submissions };
}

export function version() {
  const hash = (name: string) => Bun.SHA256.hash(Bun.mmap(join(directory, name)), "hex");
  return "facts/1/" + hash("companyfacts.zip") + "/" + hash("submissions.zip");
}

export const ready = join(directory, "ready.json");
export const pending = join(directory, "pending.json.gz");
export const cache = join(directory, "state", "issuers.json.gz");
