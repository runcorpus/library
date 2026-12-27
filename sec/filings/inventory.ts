import { Database } from "bun:sqlite";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { fromBufferPromise, type Entry } from "yauzl";
import { directory, plain, zipReader } from "../shared";

export const path = (...parts: string[]) => join(directory, ...parts);
export const forms = ["8-K", "10-Q", "10-K"];
export type Filing = {
  accession: string; form: string; filed: string; cik: string; issuer: string;
  filename: string; period: string; items: string; size: number; accepted: string;
};

// Some historical Submissions records point to the first attachment
// (even a graphic) instead of the report. Select by TYPE in the envelope.
export function useEnvelope(filename: string, filed: string) {
  return !filename || /\.(?:paper|gif|jpe?g|xfd|frm)$/i.test(filename) ||
    (filed < "2002" && /^0+1\.txt$/i.test(filename)) ||
    (filed < "2004" && /^ex(?:hibit|h)?[-_. ]*\d/i.test(filename));
}

export function urlFor(f: Filing) {
  const root = "https://www.sec.gov/Archives/edgar/data/" + Number(f.cik) + "/";
  // Early EDGAR filings are served in their original SGML envelope.
  if (useEnvelope(f.filename, f.filed))
    return root + f.accession + ".txt";
  return root + f.accession.replaceAll("-", "") + "/" + encodeURIComponent(f.filename);
}

export function openCatalog(file: string) {
  const db = new Database(file, { create: true, strict: true });
  db.exec("PRAGMA cache_size=-384000; PRAGMA temp_store=FILE; PRAGMA journal_mode=DELETE");
  return db;
}

// Only compact source facts and join keys live here. No filing text is cached.
export async function inventory() {
  await mkdir(path("state"), { recursive: true });
  const tmp = path("new.sqlite");
  await rm(tmp, { force: true });
  const db = openCatalog(tmp);
  db.exec(`CREATE TABLE filings(
    accession TEXT PRIMARY KEY, form TEXT, filed TEXT, cik TEXT, issuer TEXT,
    filename TEXT DEFAULT '', period TEXT DEFAULT '', items TEXT DEFAULT '',
    size INTEGER DEFAULT 0, accepted TEXT DEFAULT ''
  ) WITHOUT ROWID; CREATE TABLE version (digest TEXT, total INTEGER)`);
  const insert = db.prepare(`INSERT INTO filings(accession,form,filed,cik,issuer) VALUES(?,?,?,?,?)
    ON CONFLICT(accession) DO UPDATE SET cik=excluded.cik,issuer=excluded.issuer
      WHERE excluded.cik < filings.cik`);
  const files: string[] = await Bun.file(path("quarters.json")).json();
  if (!files.length || new Set(files).size !== files.length) throw Error("Invalid SEC quarter list");
  const issuers = new Set<string>();
  for (const file of files) {
    const source = gunzipSync(await Bun.file(path("indexes", file)).bytes()).toString("latin1");
    const header = /^---+\r?$/m.exec(source);
    if (!header) throw Error("Missing SEC header " + file);
    let matched = 0;
    db.transaction(() => {
      for (const line of source.slice(header.index + header[0].length).split(/\r?\n/)) {
        if (!line) continue;
        if (!/\|(?:8-K|10-K|10-Q)\|/.test(line)) continue;
        const m = /^(\d{1,10})\|(.*)\|(8-K|10-K|10-Q)\|(\d{4}-\d\d-\d\d)\|edgar\/data\/(\d+)\/(\d{10}-\d\d-\d{6})\.txt$/.exec(line);
        if (!m || Number(m[1]) !== Number(m[5])) throw Error("Bad " + file + " row: " + line);
        const cik = m[1].padStart(10, "0");
        issuers.add(cik);
        insert.run(m[6], m[3], m[4], cik, plain(m[2]) || "CIK " + cik);
        matched++;
      }
    })();
    if (!matched && file !== files.at(-1)) throw Error("No filings in " + file);
  }
  console.error("Read SEC master indexes", files.length, "quarters", issuers.size, "issuers");
  const update = db.prepare(`UPDATE filings SET filename=?, period=?, items=?, size=?, accepted=?
    WHERE accession=? AND cik=? AND form=? AND filed=?`);
  type History = { accessionNumber: string[]; form: string[]; filingDate: string[];
    primaryDocument: string[]; reportDate: string[]; items: string[]; size: number[]; acceptanceDateTime: string[] };
  const add = (cik: string, h: History) => {
    for (let i = 0; i < h.accessionNumber.length; i++) {
      if (!forms.includes(h.form[i])) continue;
      const file = h.primaryDocument[i] || "";
      if (/[/\\\x00-\x1F]/.test(file) || file === "." || file === "..")
        throw Error("Invalid primary path for " + h.accessionNumber[i]);
      update.run(useEnvelope(file, h.filingDate[i]) ? "" : file, h.reportDate[i] || "", h.items[i] || "", h.size[i] || 0,
        h.acceptanceDateTime[i] || "", h.accessionNumber[i], cik, h.form[i], h.filingDate[i]);
    }
  };
  // The SEC exposes filing histories as one ZIP. Only inflate relevant issuers.
  const bytes = Buffer.from(Bun.mmap(path("submissions.zip")).buffer);
  const zip = await fromBufferPromise(bytes, { autoClose: false });
  const { read } = zipReader<Entry>(bytes, zip);
  const pages = new Map<string, Entry>();
  const profiles: Entry[] = [];
  for await (const entry of zip.eachEntry()) {
    const id = entry.fileName.slice(3, 13);
    if (!issuers.has(id)) continue;
    if (/^CIK\d{10}\.json$/.test(entry.fileName)) profiles.push(entry);
    else if (/^CIK\d{10}-submissions-\d+\.json$/.test(entry.fileName)) pages.set(entry.fileName, entry);
  }
  if (!profiles.length) throw Error("Empty SEC history");
  db.exec("BEGIN");
  for (const profile of profiles) {
    const cik = profile.fileName.slice(3, 13);
    const issuer = JSON.parse(await read(profile));
    if (Number(issuer.cik) !== Number(cik)) throw Error("SEC profile mismatch " + cik);
    add(cik, issuer.filings.recent);
    for (const { name } of issuer.filings.files) {
      const page = pages.get(name);
      if (!page || !name.startsWith("CIK" + cik + "-")) throw Error("Missing history " + name);
      add(cik, JSON.parse(await read(page)));
    }
  }
  zip.close();
  const hash = new Bun.CryptoHasher("sha256");
  let total = 0;
  for (const f of db.query("SELECT * FROM filings ORDER BY accession").iterate()) {
    hash.update(JSON.stringify(f) + "\n");
    total++;
  }
  const digest = hash.digest("hex");
  db.run("INSERT INTO version VALUES (?,?)", [digest, total]);
  db.exec("COMMIT");
  console.error("Pinned SEC inventory", digest, total, db.query("SELECT form,count(*) AS n,sum(size=0) AS noHistory FROM filings GROUP BY form").all());
  db.close();
  await rename(tmp, path("current.sqlite"));
}

if (import.meta.main) await inventory();
