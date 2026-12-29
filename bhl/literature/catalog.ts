import { Database } from "bun:sqlite";
import { decodeHTMLStrict } from "entities";
import { mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { bucket, list, type Entry } from "./source";

export const scratch = join(import.meta.dir, "../../.scratch/bhl");
const tables = {
  title: "TitleID MARCBibID MARCLeader FullTitle ShortTitle PublicationDetails CallNumber StartYear EndYear LanguageCode TL2Author TitleURL CreationDate",
  creator: "TitleID CreatorID CreatorType CreatorName CreationDate",
  item: "ItemID TitleID ThumbnailPageID BarCode MARCItemID CallNumber VolumeInfo ItemURL ItemTextURL ItemPDFURL ItemImagesURL LocalID Year InstitutionName ZQuery CreationDate CopyrightStatus RightsStatement LicenseType RightsHolder",
  part: "PartID ItemID ContributorName SequenceOrder SegmentType Title ContainerTitle PublicationDetails Volume Series Issue Date PageRange StartPageID LanguageName SegmentUrl ExternalUrl DownloadUrl RightsStatus RightsStatement LicenseName LicenseUrl RightsHolder BarCode",
  partcreator: "PartID CreatorID CreatorName CreationDate",
  partpage: "PartID PageID ItemID SequenceOrder CreationDate",
  page: "PageID ItemID SequenceOrder Year Volume Issue PagePrefix PageNumber PageTypeName CreationDate Implied",
};
type Table = keyof typeof tables;

export async function release() {
  const files = await list("data/");
  const sources = (Object.keys(tables) as Table[]).map(name => {
    const file = files.find(f => f.key === "data/" + name + ".txt.gz");
    if (!file?.size) throw Error("Missing export " + name);
    return { name, ...file };
  });
  const date = sources[0].modified.slice(0, 10);
  if (sources.some(f => !f.modified.startsWith(date))) throw Error("Mixed BHL releases, retry after export");
  return { sources, date, digest: Bun.SHA256.hash(JSON.stringify(sources), "hex") };
}

export function plain(s: string) {
  return decodeHTMLStrict(s).replace(/<\/?[a-z][^>]*>/gi, " ").replace(/\[\[|\]\]|\{\{|\}\}/g, "")
    .replace(/[\s\u0000-\u001f\u200b-\u200f]+/gu, " ").trim();
}

function positive(s: string) {
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n <= 0) throw Error("Invalid BHL ID or sequence " + s);
  return n;
}

async function load(file: Entry & { name: Table }, dir: string, consume: (r: string[]) => void) {
  const path = join(dir, file.name + ".gz");
  const url = bucket + "/" + file.key;
  const pin = 'If-Match: "' + file.etag + '"';
  await Bun.$`curl -fsS --retry 5 --retry-all-errors --connect-timeout 30 --speed-time 90 --speed-limit 1024 -H ${pin} -o ${path} ${url}`;
  if ((await stat(path)).size !== file.size) throw Error("Short transfer " + url);
  const gzip = Bun.spawn(["gzip", "-dc", path], { stdout: "pipe", stderr: "inherit" });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const header = tables[file.name].split(" ");
  let buffer = "", rows = 0;
  try {
    for await (const chunk of gzip.stdout) {
      const lines = (buffer + decoder.decode(chunk, { stream: true })).split("\n");
      buffer = lines.pop()!;
      for (let line of lines) {
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (!rows++) {
          if (line !== header.join("\t")) throw Error("Unexpected header " + file.name);
          continue;
        }
        const cells = line.split("\t");
        if (cells.length !== header.length) throw Error("Malformed " + file.name + " row " + rows);
        consume(cells);
      }
    }
    if (buffer + decoder.decode() || rows < 2 || await gzip.exited !== 0) throw Error("Incomplete " + file.key);
    console.error(file.name, rows - 1, "rows", file.size, "bytes", file.etag);
  } finally {
    if (gzip.exitCode === null) gzip.kill();
    await gzip.exited;
    await rm(path);
  }
}

function loaders(db: Database) {
  db.exec(`
    PRAGMA journal_mode=OFF;
    PRAGMA synchronous=OFF;
    PRAGMA cache_size=-262144;
    PRAGMA temp_store=FILE;
    CREATE TABLE title(id INTEGER PRIMARY KEY, name, year);
    CREATE TABLE author(work INTEGER, name TEXT);
    CREATE TABLE book(item INTEGER, title INTEGER, volume, year, institution, PRIMARY KEY(item,title)) WITHOUT ROWID;
    CREATE TABLE part(id INTEGER PRIMARY KEY, item INTEGER, name, journal, volume, issue, date, range, standalone INTEGER);
    CREATE TABLE link(page INTEGER, part INTEGER, seq INTEGER, item INTEGER);
    CREATE TABLE page(id INTEGER PRIMARY KEY, owner INTEGER, seq INTEGER, year, volume, issue, number, kind);
  `);
  const title = db.prepare("INSERT INTO title VALUES (?,?,?)");
  const author = db.prepare("INSERT INTO author VALUES (?,?)");
  const book = db.prepare("INSERT INTO book VALUES (?,?,?,?,?)");
  const part = db.prepare("INSERT INTO part VALUES (?,?,?,?,?,?,?,?,?)");
  const link = db.prepare("INSERT INTO link VALUES (?,?,?,?)");
  const page = db.prepare("INSERT INTO page VALUES (?,?,?,?,?,?,?,?)");
  // A single scan can have several page types and printed numbers. Collapse
  // adjacent TSV rows by PageID before assigning the URL or joining articles.
  let last = 0, owner = 0, seq = 0;
  let year = "", volume = "", issue = "", number = "", kind = "";
  function finish() {
    if (last) page.run(last, owner, seq, year, volume, issue, number, kind);
  }
  function combine(a: string, b: string) {
    return !a ? b : !b || a.split(" · ").includes(b) ? a : a + " · " + b;
  }
  const add: Record<Table, (r: string[]) => void> = {
    title: r => title.run(positive(r[0]), plain(r[3]) || plain(r[4]), plain(r[7])),
    creator: r => author.run(positive(r[0]), plain(r[3])),
    item: r => book.run(positive(r[0]), positive(r[1]), plain(r[6]), plain(r[12]), plain(r[13])),
    part: r => {
      // The export can include a second row without the parent item.
      if (r[1]) part.run(positive(r[0]), positive(r[1]), plain(r[5]), plain(r[6]), plain(r[8]),
        plain(r[10]), plain(r[11]), plain(r[12]), Number(!!r[23].trim()));
    },
    partcreator: r => author.run(-positive(r[0]), plain(r[2])),
    partpage: r => link.run(positive(r[1]), positive(r[0]), positive(r[3]), positive(r[2])),
    page: r => {
      const id = positive(r[0]), item = positive(r[1]), sequence = positive(r[2]);
      const printed = r[7] ? plain(r[6] + " " + r[7]) : "";
      if (id !== last) {
        if (id < last) throw Error("Unordered page export at " + id);
        finish();
        last = id; owner = item; seq = sequence;
        year = r[3]; volume = r[4]; issue = r[5]; number = printed; kind = r[8];
      } else {
        if (owner !== item || seq !== sequence) throw Error("Conflicting page identity " + id);
        number = combine(number, printed);
        kind = combine(kind, r[8]);
        year = combine(year, r[3]);
        volume = combine(volume, r[4]);
        issue = combine(issue, r[5]);
      }
    },
  };
  return { add, finish };
}

// Only the unpartitioned monthly lookup tables need a disk join. Keep the
// derived rows for retries. No page text or images go into the database.
export async function catalog(pin: Awaited<ReturnType<typeof release>>) {
  await mkdir(scratch, { recursive: true });
  const path = catalogPath(pin.digest);
  if (!await Bun.file(path).exists()) {
    const dir = await mkdtemp(join(scratch, "join-"));
    const temp = join(dir, "catalog.sqlite");
    const db = new Database(temp, { create: true });
    try {
      const { add, finish } = loaders(db);
      for (const file of pin.sources) {
        db.run("BEGIN");
        await load(file, dir, add[file.name]);
        if (file.name === "page") finish();
        db.run("COMMIT");
      }
      db.exec(`
        CREATE INDEX creators ON author(work);
        CREATE INDEX articles ON link(page,part);
        CREATE INDEX parts ON part(item,standalone);
      `);
      if (db.query("SELECT 1 FROM link l LEFT JOIN part p ON p.id=l.part WHERE p.id IS NULL OR p.item<>l.item LIMIT 1").get()
        || db.query("SELECT 1 FROM book b LEFT JOIN title t ON t.id=b.title WHERE t.id IS NULL LIMIT 1").get())
        throw Error("Unresolved bibliographic references");
      // Standalone articles are absent from page.txt. Preserve other linked
      // pages without a volume sequence too. A volume page always wins.
      db.exec(`
        INSERT INTO page(id,owner,seq)
        SELECT l.page, CASE WHEN p.standalone THEN -p.id ELSE p.item END,
               CASE WHEN p.standalone THEN l.seq END
        FROM link l JOIN part p ON p.id=l.part LEFT JOIN page a ON a.id=l.page
        WHERE a.id IS NULL ORDER BY p.standalone DESC, p.id, l.seq
        ON CONFLICT(id) DO NOTHING;
        CREATE INDEX pages ON page(owner);
      `);
      console.error("Catalog", db.query("SELECT count(*) AS pages FROM page").get());
      db.close();
      await rename(temp, path);
    } finally {
      db.close();
      await rm(dir, { recursive: true, force: true });
    }
  }
  return new Database(path, { readonly: true });
}

export function catalogPath(digest: string) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw Error("Invalid catalog digest");
  return join(scratch, "catalog-1-" + digest + ".sqlite");
}

type Title = { id: number; name: string; authors?: string[] };
type Book = Title & { volume: string; year: string; institution: string };
export type Article = Title & {
  item: number; journal: string; volume: string; issue: string; date: string; range: string; sequence: number;
};
export type Page = {
  id: number; seq: number | null; year: string; volume: string; issue: string;
  number: string; kind: string; parts: Article[];
};
export type Work = { owner: number; item: number; books: Book[]; pages: Page[] };

export function volumes(db: Database, items: number[]) {
  if (!items.length) return db.query<{ owner: number; count: number }, []>(
    "SELECT owner,count(*) AS count FROM page GROUP BY owner ORDER BY owner").all();
  const parts = db.query<{ id: number }, [number]>("SELECT id FROM part WHERE item=? AND standalone=1");
  const size = db.query<{ n: number }, [number]>("SELECT count(*) AS n FROM page WHERE owner=?");
  return items.flatMap(item => {
    const ids = [item, ...parts.all(item).map(p => -p.id)];
    const units = ids.map(owner => ({ owner, count: size.get(owner)!.n })).filter(u => u.count);
    if (!units.length) throw Error("Unknown BHL item " + item);
    return units;
  }).sort((a, b) => a.owner - b.owner);
}

export function lookup(db: Database) {
  const book = db.query<Book, [number]>(`
    SELECT t.id,t.name,b.volume,b.year,b.institution FROM book b JOIN title t ON t.id=b.title
    WHERE b.item=? ORDER BY t.id`);
  const authors = db.query<{ name: string }, [number]>(
    "SELECT DISTINCT name FROM author WHERE work=? AND name<>'' ORDER BY rowid");
  const articles = db.query<Article, [number]>(
    "SELECT id,item,name,journal,volume,issue,date,range FROM part WHERE id=?");
  const pages = db.query<Page & { part: number | null; sequence: number }, [number]>(`
    SELECT p.id,p.seq,p.year,p.volume,p.issue,p.number,p.kind,l.part,l.seq AS sequence
    FROM page p LEFT JOIN link l ON l.page=p.id WHERE p.owner=? ORDER BY p.id,l.part,l.seq`);
  function names(id: number) {
    const result = authors.all(id).map(a => a.name);
    return result.length ? result : undefined;
  }
  return (owner: number): Work => {
    const item = owner > 0 ? owner : articles.get(-owner)!.item;
    const books = book.all(item).map(b => ({ ...b, authors: names(b.id) }));
    if (!books.length || books.some(b => !b.name)) throw Error("Missing title for item " + item);
    const rows: Page[] = [];
    const parts = new Map<number, Article>();
    for (const { part, sequence, ...row } of pages.iterate(owner)) {
      if (rows.at(-1)?.id !== row.id) rows.push({ ...row, parts: [] });
      if (part === null) continue;
      if (!parts.has(part)) {
        const article = articles.get(part)!;
        // Some contributors escaped entities before BHL escaped the TSV.
        parts.set(part, { ...article, name: plain(article.name), journal: plain(article.journal),
          authors: names(-part) });
      }
      const links = rows.at(-1)!.parts;
      if (links.at(-1)?.id !== part) links.push({ ...parts.get(part)!, sequence });
    }
    return { owner, item, books, pages: rows };
  };
}
