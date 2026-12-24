import { Database } from "bun:sqlite";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { articleUrl } from "./articles";
import { download } from "./source";

// Read the dated page table as data. Wikimedia writes one tuple per line.
// Reject schema or framing changes before trusting a missing title.
async function loadPages(path: string, db: Database) {
  const insert = db.query("INSERT INTO pages VALUES (?)");
  const columns = ["page_id", "page_namespace", "page_title", "page_is_redirect"];
  let inserting = false;
  let count = 0;
  function read(line: string) {
    if (!inserting) {
      if (columns.length && line.startsWith("  `")) {
        if (line.split("`")[1] !== columns.shift()) throw new Error("Unexpected Wikipedia page schema");
      } else if (line === "INSERT INTO `page` VALUES" && !columns.length) {
        inserting = true;
      } else if (line.startsWith("INSERT") || line.startsWith("(")) {
        throw new Error("Unexpected Wikipedia page format");
      }
      return;
    }
    const row = /^\(\d+,(-?\d+),'((?:[^'\\]|\\.)*)',([01]),/.exec(line);
    if (!row || !(line.endsWith("),") || line.endsWith(");"))) throw new Error("Invalid Wikipedia page row");
    inserting = line.endsWith(",");
    if (row[1] !== "0" || row[3] !== "0") return;
    const title = row[2].replace(/\\(.)/g, (_, c: string) => {
      if (!["'", '"', "\\"].includes(c)) throw new Error("Unexpected escape in Wikipedia title");
      return c;
    }).replaceAll("_", " ");
    if (!title) throw new Error("Empty Wikipedia title");
    insert.run(title);
    count++;
  }

  await pipeline(createReadStream(path), createGunzip(), async chunks => {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let tail = "";
    for await (const chunk of chunks) {
      const lines = (tail + decoder.decode(chunk, { stream: true })).split("\n");
      tail = lines.pop()!;
      for (const line of lines) read(line);
    }
    if (tail || decoder.decode() || inserting || !count) throw new Error("Incomplete Wikipedia page inventory");
  });
  console.error("Wikipedia non-redirect articles:", count);
}

async function* corpusUrls(base: string) {
  let cursor: string | null = null;
  do {
    const args: string[] = cursor ? ["--cursor", cursor] : [];
    const page = await Bun.$`corpus scan ${base} --limit 4096 --json ${args}`.json();
    for (const { url } of page.items) yield url as string;
    if (page.cursor !== null && (typeof page.cursor !== "string" || !page.cursor || page.cursor === cursor)) {
      throw new Error("Invalid Wikipedia corpus scan cursor");
    }
    cursor = page.cursor;
  } while (cursor);
}

// Keep millions of titles in a disposable disk index. Only the symmetric
// difference travels in the plan, and every candidate still needs a live lookup.
export async function differences(path: string, urls: AsyncIterable<string>) {
  const db = new Database(path + ".sqlite");
  const titles: string[] = [];
  function candidate(title: string) {
    if (titles.length >= 100_000) throw new Error("Over 100,000 Wikipedia differences. Check the baseline before repair.");
    titles.push(title);
  }
  try {
    db.run("PRAGMA cache_size = -262144");
    db.run("BEGIN");
    db.run("CREATE TABLE pages (title TEXT PRIMARY KEY) WITHOUT ROWID");
    await loadPages(path, db);
    const match = db.query("DELETE FROM pages WHERE title = ?");
    const prefix = articleUrl("");
    for await (const url of urls) {
      const title = decodeURIComponent(url.slice(prefix.length)).replaceAll("_", " ");
      if (!title || articleUrl(title) !== url) throw new Error("Unexpected Wikipedia corpus URL");
      if (!match.run(title).changes) candidate(title);
    }
    const extra = titles.length;
    for (const row of db.query<{ title: string }, []>("SELECT title FROM pages").iterate()) candidate(row.title);
    console.error(`Wikipedia titles to verify: ${extra} corpus-only, ${titles.length - extra} dump-only`);
    return titles.sort();
  } finally {
    if (db.inTransaction) db.run("ROLLBACK");
    db.close();
  }
}

export async function monthlyInventory(dir: string, base: string, previous: string, through: string) {
  const snapshot = new Date().toISOString().slice(0, 7) + "-01";
  if (snapshot <= previous || through < snapshot + "T00:00:00Z") return;
  if (!/^[a-f0-9]{64}$/.test(base)) throw new Error("Expected a pinned Wikipedia corpus digest");
  const date = snapshot.replaceAll("-", "");
  const root = `https://dumps.wikimedia.org/enwiki/${date}/`;
  const status = await fetch(root + "dumpstatus.json", {
    headers: { "User-Agent": "CorpusLibrary/1.0 (+https://github.com/runcorpus/library)" },
    signal: AbortSignal.timeout(60_000),
  });
  if (status.status === 404) {
    await status.body?.cancel();
    console.error(`No Wikipedia dump yet for ${snapshot}`);
    return;
  }
  if (!status.ok) throw new Error(`Wikipedia dump status HTTP ${status.status}`);
  const job = (await status.json()).jobs.pagetable;
  if (job?.status !== "done") {
    console.error(`Wikipedia page table for ${snapshot} is not ready`);
    return;
  }
  const name = `enwiki-${date}-page.sql.gz`;
  const file = job.files[name];
  if (!Number.isSafeInteger(file?.size) || file.size < 1 || !/^[a-f0-9]{40}$/.test(file.sha1)) {
    throw new Error("Invalid Wikipedia page table manifest");
  }
  const path = join(dir, name + ".part");
  await download(root + name, path, AbortSignal.timeout(60 * 60_000));
  const hash = new Bun.CryptoHasher("sha1");
  for await (const chunk of Bun.file(path).stream()) hash.update(chunk);
  if (Bun.file(path).size !== file.size || hash.digest("hex") !== file.sha1) {
    throw new Error("Wikipedia page table checksum mismatch");
  }
  return { snapshot, titles: await differences(path, corpusUrls(base)) };
}
