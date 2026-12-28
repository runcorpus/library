import { createReadStream } from "node:fs";
import { mkdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { namespaces } from "./changes";
import { key } from "./entry";
import { directory, inventory, type Labels } from "./inventory";

// Read the dated page table as data. Wikimedia writes one tuple per line.
// Reject schema or framing changes before trusting a missing title.
async function loadPages(path: string) {
  const pages = new Map<string, boolean>();
  const columns = ["page_id", "page_namespace", "page_title", "page_is_redirect"];
  let inserting = false;
  let count = 0;
  function read(line: string) {
    if (!inserting) {
      if (columns.length && line.startsWith("  `")) {
        if (line.split("`")[1] !== columns.shift()) throw new Error("Unexpected Wiktionary page schema");
      } else if (line === "INSERT INTO `page` VALUES" && !columns.length) {
        inserting = true;
      } else if (line.startsWith("INSERT") || line.startsWith("(")) {
        throw new Error("Unexpected Wiktionary page format");
      }
      return;
    }
    const row = /^\(\d+,(-?\d+),'((?:[^'\\]|\\.)*)',([01]),/.exec(line);
    if (!row || !(line.endsWith("),") || line.endsWith(");"))) throw new Error("Invalid Wiktionary page row");
    inserting = line.endsWith(",");
    const prefix = namespaces.get(Number(row[1]));
    if (prefix === undefined || row[3] !== "0") return;
    const title = prefix + row[2].replace(/\\(.)/g, (_, c: string) => {
      if (!["'", '"', "\\"].includes(c)) throw new Error("Unexpected escape in Wiktionary title");
      return c;
    }).replaceAll("_", " ");
    if (!title) throw new Error("Empty Wiktionary title");
    if (prefix === "Appendix:" && !title.includes("/")) return;
    if (/\/translations(?:\/\d+)?$/.test(title)) return;
    pages.set(key(title), false);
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
    if (tail || decoder.decode() || inserting || !count) throw new Error("Incomplete Wiktionary page inventory");
  });
  if (count !== pages.size) throw new Error("Duplicate Wiktionary page");
  return pages;
}

// Compare titles once, regardless of how many languages a page has. Resolve
// both sides of the difference live so an older table cannot roll back edits.
export async function differences(path: string, suffixes: AsyncIterable<string>) {
  const pages = await loadPages(path);
  const titles = new Set<string>();
  function candidate(id: string) {
    if (titles.size >= 100_000) throw new Error("Over 100,000 Wiktionary differences. Check the source before repair.");
    const title = decodeURIComponent(id).replaceAll("_", " ");
    if (!title || key(title) !== id) throw new Error("Invalid Wiktionary page URL");
    titles.add(title);
  }
  for await (const suffix of suffixes) {
    const pos = suffix.indexOf("#");
    const id = pos < 0 ? suffix : suffix.slice(0, pos);
    if (pages.has(id)) pages.set(id, true);
    else candidate(id);
  }
  const extra = titles.size;
  for (const [id, seen] of pages) if (!seen) candidate(id);
  console.error(`Wiktionary titles to check: ${extra} corpus-only, ${titles.size - extra} table-only`);
  return titles;
}

export async function monthly(labels: Labels, through: string) {
  const month = new Date().toISOString().slice(0, 7) + "-01";
  const date = month.replaceAll("-", "");
  const previous = labels["source.reconciled_snapshot"] ?? labels["source.snapshot"];
  if (date <= previous || through < month + "T00:00:00Z") return;
  const base = "https://dumps.wikimedia.org/enwiktionary/" + date + "/";
  const response = await fetch(base + "dumpstatus.json", {
    headers: { "User-Agent": "CorpusLibrary/1.0 (+https://github.com/runcorpus/library)" },
    signal: AbortSignal.timeout(60_000),
  });
  if (response.status === 404) { await response.body?.cancel(); return; }
  if (!response.ok) throw new Error("Wiktionary dump status HTTP " + response.status);
  const job = (await response.json()).jobs.pagetable;
  if (job?.status !== "done") return;
  const name = `enwiktionary-${date}-page.sql.gz`;
  const file = job.files[name];
  if (!Number.isSafeInteger(file?.size) || file.size < 1 || !/^[a-f0-9]{40}$/.test(file.sha1)) {
    throw new Error("Invalid Wiktionary page inventory");
  }
  return async () => {
    await mkdir(directory, { recursive: true });
    const path = join(directory, name + ".part");
    await Bun.$`curl -fsSL --retry 4 --retry-all-errors --connect-timeout 30 --max-time 1800 -C - -o ${path} ${base + name}`;
    try {
      const hash = new Bun.CryptoHasher("sha1");
      for await (const chunk of Bun.file(path).stream()) hash.update(chunk);
      if (Bun.file(path).size !== file.size || hash.digest("hex") !== file.sha1) {
        throw new Error("Wiktionary page table checksum mismatch");
      }
      return { titles: await differences(path, inventory()), labels: {
        "source.reconciled_snapshot": date, "source.page_table_sha1": file.sha1,
      } };
    } finally {
      await unlink(path);
    }
  };
}
