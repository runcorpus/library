import { expect, test } from "bun:test";
import { mkdtemp, mkdir, open, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { importDump } from "./dump";
import { spool } from "./inflate";
import { differences } from "./inventory";
import { openExport, resumeIndex } from "./source";

const date = "2026-12-01";
const url = `https://dumps.wikimedia.org/other/mediawiki_content_current/enwiki/${date}/xml/bzip2/`;

async function fixture<T>(run: (dir: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), "enwiki-"));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true });
  }
}

test("monthly repair checks both sides of the article inventory and rejects a partial table", () => fixture(async dir => {
  const path = join(dir, "page.sql.gz");
  const sql = [
    "CREATE TABLE `page` (", "  `page_id` int,", "  `page_namespace` int,",
    "  `page_title` varbinary(255),", "  `page_is_redirect` tinyint", ");",
    "INSERT INTO `page` VALUES",
    "(1,0,'All_Souls\\'_Day',0,0),",
    "(2,0,'Old_title',1,0),",
    "(3,1,'Talk_page',0,0),",
    "(4,0,'New_title',0,0);",
  ].join("\n") + "\n";
  async function* urls() {
    yield "https://en.wikipedia.org/wiki/All_Souls%27_Day";
    yield "https://en.wikipedia.org/wiki/Old_title";
  }
  await writeFile(path, Bun.gzipSync(sql));
  expect(await differences(path, urls())).toEqual(["New title", "Old title"]);
  await writeFile(path, Bun.gzipSync(sql.slice(0, -2) + ",\n"));
  await expect(differences(path, urls())).rejects.toThrow("Incomplete");
}));

test("a growing XML file waits for the trailer and reports late decompression failures", () => fixture(async dir => {
  const file = await open(join(dir, "test"), "wx+");
  try {
    const end = Promise.withResolvers<void>();
    async function* bytes() {
      yield Buffer.from("first");
      await end.promise;
      yield Buffer.from("last");
      throw new Error("Corrupt bzip2 trailer");
    }
    const { input } = spool(file, bytes());
    expect((await input.next()).value?.toString()).toBe("first");
    const next = input.next();
    end.resolve();
    expect((await next).value?.toString()).toBe("last");
    await expect(input.next()).rejects.toThrow("Corrupt bzip2 trailer");
  } finally { await file.close(); }
}));

test("a bad later archive preserves the prior flush and resume starts at the failed range", () => fixture(async dir => {
  const cache = join(dir, date);
  await mkdir(cache);
  const archives = [1, 2, 3].map(id => {
    const name = `enwiki-${date}-p${id}p${id}.xml.bz2`;
    const page = `<page><title>Article ${id}</title><id>${id}</id><ns>0</ns>` +
      `<revision><text>History of article ${id}.</text></revision></page>`;
    const xml = Buffer.from(`<mediawiki xml:lang="en">${page}</mediawiki>`);
    const compressed = Bun.spawnSync(["bzip2", "-c"], { stdin: xml });
    expect(compressed.exitCode).toBe(0);
    const data = compressed.stdout;
    return { name, data, sha: Bun.SHA256.hash(data, "hex") };
  });
  const sums = archives.map(a => a.sha + "  " + a.name).join("\n");
  await writeFile(join(cache, "SHA256SUMS"), sums);
  for (const [index, a] of archives.entries()) await writeFile(join(cache, a.name), index === 1 ? "damaged" : a.data);
  const identity = { "source.snapshot": date, "source.url": url, "source.parser": "enwiki/4",
    "source.manifest": Bun.SHA256.hash(sums, "hex") };
  const saved = { ...identity, "source.cursor": "0", "source.complete": "false" };
  const source = await openExport(date, saved, dir);
  const first = importDump(source.archives, source.identity, 0, source.prepare);
  const operations = [];
  for (;;) {
    const { value, done } = await first.next();
    if (done) throw new Error("No archive checkpoint");
    operations.push(value);
    if ("op" in value && value.op === "flush") break;
  }
  expect(operations.at(-2)).toEqual({ op: "label", labels: { ...saved, "source.cursor": "1" } });
  await expect(first.next()).rejects.toThrow("SHA-256 mismatch");
  await writeFile(join(cache, archives[1].name), archives[1].data);
  // A successful restart must not require the completed prefix.
  await rm(join(cache, archives[0].name));
  const cursor = resumeIndex({ ...saved, "source.cursor": "1" }, identity, 3);
  const resumed = await Array.fromAsync(importDump(source.archives, source.identity, cursor, source.prepare));
  expect(resumed.flatMap(op => "meta" in op ? [op.meta] : [])).toEqual([
    { title: "Article 2", description: "History of article 2." },
    { title: "Article 3", description: "History of article 3." },
  ]);
  expect(resumed.filter(op => "op" in op && op.op === "flush")).toHaveLength(1);
  expect(resumed.at(-1)).toEqual({ op: "label", labels: { ...identity, "source.cursor": "3",
    "source.complete": "true", "source.updated_through": date + "T00:00:00Z" } });
  expect((await readdir(cache)).filter(path => path.endsWith(".xml"))).toEqual([]);
}));
