import { closeSync, openSync, readSync } from "node:fs";
import { parseFragment, type DefaultTreeAdapterTypes as HTML } from "parse5";

type Location = { ids: number[]; cluster: number; blob: number };

function bytes(fd: number, offset: number, length: number) {
  const b = Buffer.allocUnsafe(length);
  if (readSync(fd, b, 0, length, offset) !== length) throw Error("Truncated ZIM file");
  return b;
}

// Only the checksummed Kiwix ZIM 6.3 export. Map its path directory at the
// end of the file and decompress matching Zstandard clusters once, in order.
export function* articles(path: string, names: Map<string, number[]>) {
  const fd = openSync(path, "r");
  try {
    const header = bytes(fd, 0, 80);
    if (header.readUInt32LE(0) !== 0x044d495a || header.readUInt16LE(4) !== 6 || header.readUInt16LE(6) !== 3)
      throw Error("Expected ZIM 6.3");
    const count = header.readUInt32LE(24);
    const paths = Number(header.readBigUInt64LE(32));
    const clusters = Number(header.readBigUInt64LE(48));
    const first = Number(bytes(fd, paths, 8).readBigUInt64LE());
    const base = Math.floor(first / 65536) * 65536;
    const directory = Buffer.from(Bun.mmap(path, { offset: base, shared: false }).buffer);
    const entry = (index: number) => Number(directory.readBigUInt64LE(paths - base + index * 8)) - base;
    const clusterOffset = (index: number) => Number(directory.readBigUInt64LE(clusters - base + index * 8));
    const hits: Location[] = [];
    for (let i = 0; i < count; i++) {
      let p = entry(i);
      if (directory[p + 3] !== 67) continue; // C namespace (content)
      const start = p + (directory.readUInt16LE(p) === 0xffff ? 12 : 16);
      const ids = names.get(directory.toString("utf8", start, directory.indexOf(0, start)));
      if (!ids) continue;
      for (let hops = 0; directory.readUInt16LE(p) === 0xffff; hops++) {
        if (hops >= 8) throw Error("ZIM redirect loop");
        p = entry(directory.readUInt32LE(p + 8));
      }
      hits.push({ ids, cluster: directory.readUInt32LE(p + 8), blob: directory.readUInt32LE(p + 12) });
    }
    console.error("English Wikipedia title or redirect matches:", hits.length);
    hits.sort((a, b) => a.cluster - b.cluster || a.blob - b.blob);
    let last = -1, data: Buffer;
    for (const { ids, cluster, blob } of hits) {
      if (cluster !== last) {
        if (cluster + 1 >= header.readUInt32LE(28)) throw Error("Unexpected article cluster");
        const start = clusterOffset(cluster);
        const compressed = bytes(fd, start, clusterOffset(cluster + 1) - start);
        if (compressed[0] !== 5) throw Error("Expected a Zstandard cluster with 32-bit offsets");
        data = Buffer.from(Bun.zstdDecompressSync(compressed.subarray(1)).buffer);
        last = cluster;
      }
      const start = data!.readUInt32LE(blob * 4), end = data!.readUInt32LE(blob * 4 + 4);
      if (start >= end || end > data!.length) throw Error("Invalid ZIM article offsets");
      yield { ids, html: data!.toString("utf8", start, end) };
    }
  } finally {
    closeSync(fd);
  }
}

function elements(node: HTML.ParentNode, tag: string): HTML.Element[] {
  return node.childNodes.filter((child): child is HTML.Element => child.nodeName === tag);
}

function classes(element: HTML.Element) {
  return element.attrs.find(a => a.name === "class")?.value.split(/\s+/) ?? [];
}

function text(node: HTML.Node): string {
  if ("value" in node) return node.value;
  if (!("tagName" in node) || ["script", "style", "sup", "figure", "table", "audio"].includes(node.tagName)) return "";
  if (node.tagName === "br") return "\n";
  return node.childNodes.map(text).join("");
}

function plain(node: HTML.Node) {
  return text(node).replace(/\s+/gu, " ").trim();
}

// Redirects can target a different organism, a list or a nonbiological
// homonym. Require the article's own taxon, not a mere ancestor or synonym.
export function lead(html: string, name: string, rank: string, kingdom?: string) {
  const start = html.indexOf('<section data-mw-section-id="0"');
  const end = html.indexOf("</section>", start);
  if (start < 0 || end < 0 || !html.includes("infobox biota")) return;
  const section = elements(parseFragment(html.slice(start, end + 10)), "section")[0];
  const box = elements(section, "table").find(t => classes(t).includes("biota"));
  if (!box) return;
  let match = false;
  for (const body of elements(box, "tbody")) for (const row of elements(body, "tr")) {
    const cells = elements(row, "td");
    if (cells.length === 2) {
      const key = plain(cells[0]).toLowerCase().replace(/:$/, "");
      const value = text(cells[1]).split("\n")[0].trim();
      if (key === "kingdom" && kingdom && value && kingdom !== value) return;
      if (key === rank && value === name &&
          (elements(cells[1], "a").some(a => classes(a).includes("mw-selflink")) || elements(cells[1], "b").length)) {
        match = true;
      }
    } else if (cells.length === 1 && (rank === "species" || rank === "subspecies")) {
      const kind = rank === "species" ? "binomial" : "trinomial";
      for (const bold of elements(cells[0], "b")) {
        if (elements(bold, "span").some(s => classes(s).includes(kind) && plain(s) === name)) match = true;
      }
    }
  }
  if (!match) return;
  const data = elements(section, "p").map(plain).filter(Boolean).join("\n\n");
  if (!data) return;
  // Kiwix's credit and the page configuration can refer to different
  // revisions. In that case attribute the article without asserting a revision.
  const credit = /href="https:\/\/en\.wikipedia\.org\/wiki\/\?title=([^"&]+)&amp;oldid=([1-9]\d*)"/.exec(html);
  if (!credit) throw Error("Missing Wikipedia provenance for " + name);
  const title = encodeURIComponent(decodeURIComponent(credit[1]).replaceAll(" ", "_"));
  const revision = html.includes('"wgCurRevisionId":' + credit[2] + ",") ? "?oldid=" + credit[2] : "";
  return { url: "https://en.wikipedia.org/wiki/" + title + revision, data };
}
