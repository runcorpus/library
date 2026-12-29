import { decodeXML } from "entities";
import { mkdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import files from "./snapshot.json";

export const snapshot = files[0].file.split("-")[1];
export const url = "https://dumps.wikimedia.org/enwiktionary/" + snapshot + "/";
// Hash the publisher's file inventory. Page counts come separately from
// the corresponding articlesmultistreamdump index, one row per page.
const inventory = files.map(({ file, bytes, sha1 }) => ({ file, bytes, sha1 }));
export const digest = Bun.SHA256.hash(JSON.stringify(inventory), "hex");
let end = 0;
export const archives = files.map(file => {
  const match = /^enwiktionary-(\d{8})-pages-articles\d+\.xml-p(\d+)p(\d+)\.bz2$/.exec(file.file);
  if (!match || !Number.isSafeInteger(file.pages) || file.pages < 1
    || match[1] !== snapshot || +match[2] !== end + 1 || +match[3] < +match[2]
    || !/^[a-f0-9]{40}$/.test(file.sha1) || !Number.isSafeInteger(file.bytes) || file.bytes < 1) {
    throw new Error("Invalid Wiktionary manifest at " + file.file);
  }
  end = +match[3];
  return { ...file, first: +match[2], last: end };
});
type Archive = typeof archives[number];

export async function download(archive: Archive) {
  const dir = join(import.meta.dir, "../../.scratch");
  await mkdir(dir, { recursive: true });
  const path = join(dir, archive.file);
  for (let attempt = 0; attempt < 4; attempt++) {
    const file = Bun.file(path);
    if (!await file.exists() || file.size < archive.bytes) {
      console.error("Downloading", archive.file);
      const child = Bun.spawn(["curl", "-fsSL", "--connect-timeout", "30", "--max-time", "1800",
        "--retry", "3", "-C", "-", "-o", path, url + archive.file], { stderr: "inherit" });
      if (await child.exited !== 0) {
        await Bun.sleep(2000 * 2 ** attempt);
        continue;
      }
    }
    const hash = new Bun.CryptoHasher("sha1");
    for await (const bytes of Bun.file(path).stream()) hash.update(bytes);
    if (Bun.file(path).size === archive.bytes && hash.digest("hex") === archive.sha1) return path;
    console.error("Discarding incomplete or corrupt file", archive.file);
    await unlink(path);
  }
  throw new Error("Could not verify " + archive.file);
}

export function counters() {
  return { pages: 0, outside: 0, redirects: 0, empty: 0, translations: 0, main: 0, reconstructed: 0,
    signs: 0, appendix: 0, sections: 0, senses: 0, unheaded: 0, maintenance: 0, sparse: 0, shortened: 0 };
}

// MediaWiki XML escapes every angle bracket in revision text. Frame pages
// before decoding, and never expose contributor or edit-summary fields.
export async function* pages(input: AsyncIterable<Uint8Array>, range: Pick<Archive, "first" | "last">,
                             stats: ReturnType<typeof counters>) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let tail = "", previous = 0;
  for await (const bytes of input) {
    const parts = (tail + decoder.decode(bytes, { stream: true })).split("</page>");
    tail = parts.pop()!;
    if (tail.length > 16_000_000) throw new Error("Invalid XML page framing");
    for (const part of parts) {
      if (!previous && !part.includes("<dbname>enwiktionary</dbname>")) throw new Error("Wrong wiki");
      const head = /<page>\s*<title>([^<]+)<\/title>\s*<ns>(\d+)<\/ns>\s*<id>(\d+)<\/id>/.exec(part);
      if (!head || part.indexOf("<page>") !== part.lastIndexOf("<page>")) throw new Error("Invalid page header");
      const page = +head[3], ns = +head[2];
      if (page <= previous || page < range.first || page > range.last) throw new Error("Unexpected page " + page);
      previous = page;
      stats.pages++;
      if (![0, 100, 116, 118].includes(ns)) { stats.outside++; continue; }
      if (part.includes("<redirect ")) { stats.redirects++; continue; }
      const title = decodeXML(head[1]);
      if (/\/translations(?:\/\d+)?$/.test(title)) { stats.translations++; continue; }
      const rev = /<revision>\s*<id>(\d+)<\/id>/.exec(part);
      const body = /<text\b([^>]*?)>([^<]*)<\/text>/.exec(part);
      if (!rev || part.indexOf("<revision>") !== part.lastIndexOf("<revision>")) throw new Error("Invalid revision at " + title);
      if (!body && !/<text\b[^>]*\/>/.test(part)) throw new Error("Missing text at " + title);
      const text = body ? decodeXML(body[2]) : "";
      if (!text.trim()) { stats.empty++; continue; }
      if (!included(ns, title, text)) { stats.outside++; continue; }
      if (ns === 100) stats.appendix++;
      else if (ns === 0) stats.main++;
      else if (ns === 118) stats.reconstructed++;
      else stats.signs++;
      yield { title, page, revision: +rev[1], text };
    }
  }
  if (!previous || (tail + decoder.decode()).trim() !== "</mediawiki>") throw new Error("Incomplete XML archive");
}

// Use the same scope for dump rows and live revisions.
export function included(ns: number, title: string, text: string) {
  if (!text.trim() || /\/translations(?:\/\d+)?$/.test(title)) return false;
  if (ns !== 100) return ns === 0 || ns === 116 || ns === 118;
  const language = /^Appendix:([^/]+)\/.+/.exec(title)?.[1].replace(/ roots$/, "");
  return !!language && !["Bibliography", "Letters", "Etymology"].includes(language)
    && [...text.matchAll(/^==([^=\n]+)==[ \t]*$/gm)].some(m => m[1].trim() === language);
}
