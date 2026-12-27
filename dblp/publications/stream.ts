import { $ } from "bun";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { decodeHTMLStrict } from "entities";
import { SaxesParser } from "saxes";
import { normalizeComparable } from "../../scripts/check-collection";
import { checksum, dtd, fileURL, initial, initialHash, releaseDate } from "./release";

const snapshot = releaseDate(process.env.DBLP_SNAPSHOT ?? initial);
const archive = "dblp-" + snapshot + ".xml.gz";
const dtdHash = "03ec35cb34a4227572a0e89da407b06b6e44a6cc23e19cabc3b49b702a5f897d";
const identity = { "source.snapshot": snapshot, "source.mapping": "1" };

async function verifyInputs(dir: string, download: boolean) {
  const expected = snapshot === initial ? undefined : await checksum(snapshot);
  for (const name of [dtd, archive]) {
    const path = join(dir, name);
    if (download) {
      const url = fileURL(name);
      await $`curl -fsSL --retry 4 --retry-all-errors --connect-timeout 30 --speed-time 90 --speed-limit 1024 -o ${path} ${url}`;
    }
    const hash = new Bun.CryptoHasher("sha256");
    const publisher = name === archive && expected ? new Bun.CryptoHasher("md5") : undefined;
    for await (const chunk of Bun.file(path).stream()) {
      hash.update(chunk);
      publisher?.update(chunk);
    }
    const digest = hash.digest("hex");
    if (name === archive) {
      if (expected ? publisher?.digest("hex") !== expected : digest !== initialHash)
        throw Error("Unexpected archive digest for " + name);
      return digest;
    }
    if (digest !== dtdHash) throw Error("Unexpected DTD digest");
  }
  throw Error("Missing DBLP archive");
}

type Paper = {
  key: string;
  kind: "Journal article" | "Conference paper";
  withdrawn: boolean;
  authors: string[];
  titles: string[];
  dois: string[];
  venue?: string;
  year?: string;
  pages?: string;
  volume?: string;
  issue?: string;
};

function stats() {
  return {
    article: 0, inproceedings: 0, informal: 0, other: 0, withdrawn: 0,
    title: { native: 0, derived: 0, missing: 0, shortened: 0 },
    description: { native: 0, derived: 0, missing: 0, shortened: 0 },
    withDoi: 0, withoutAuthor: 0,
  };
}
type Stats = ReturnType<typeof stats>;

function shorten(text: string, counts: Stats["title"]) {
  if (text.length <= 255) return text;
  const chars = Array.from(text);
  if (chars.length <= 255) return text;
  counts.shortened++;
  const prefix = chars.slice(0, 254).join("");
  return (chars[254] === " " ? prefix : prefix.replace(/\s+\S*$/, "")).trimEnd() + "…";
}

function plain(text: string) {
  // Some titles contain HTML references escaped again inside XML.
  for (let i = 0; i < 4 && text.includes("&"); i++) {
    const decoded = decodeHTMLStrict(text);
    if (decoded === text) break;
    text = decoded;
  }
  return text
    .replace(/<\/?(?:a|b|br|div|em|i|p|span|strong|sub|sup|tt|u|ul|ol|li|table|tr|td|th|h[1-6])(?:\s+[^<>]*)?\/?>/gi, "")
    // Separate adjacent grouping symbols in formulas and quoted templates.
    .replace(/(\[)(?=\[)|(\{)(?=\{)/g, "$& ")
    .replace(/\s+/g, " ").trim();
}

function document(p: Paper, counts: Stats) {
  const { key, kind, authors, titles, dois, venue, year, pages, volume, issue } = p;
  if (!key || /(?:^|\/)\.{1,2}(?:\/|$)/.test(key)) throw Error("Unexpected DBLP key " + key);
  const path = /^[\w./:~-]+$/.test(key) ? key : key.split("/").map(encodeURIComponent).join("/");
  const by = authors.length ? authors[0] + (authors.length > 1 ? " et al." : "") : "";
  const citation = [venue, year, volume && "vol. " + volume, issue && "no. " + issue,
    pages && "pp. " + pages].filter(Boolean).join(", ");
  const native = titles.find(t => /\p{L}/u.test(t) &&
    !/^(?:n\/a|na|none|null|undefined|untitled|todo|tbd|[a-z]{0,4}[-_]?\d{4,})\.?$/i.test(t));
  const full = native || [by, citation, dois[0]].filter(Boolean).join(" · ");
  const summary = [(p.withdrawn ? "Withdrawn · " : "") + kind + (by ? " by " + by : ""), citation].filter(Boolean).join(" · ");
  const title = shorten(full, counts.title);
  const description = shorten(summary, counts.description);
  if (!title) {
    counts.title.missing++;
    throw Error("Missing title for " + key);
  }
  if ((!citation && !by) || normalizeComparable(description) === normalizeComparable(title)) {
    counts.description.missing++;
    throw Error("Missing distinct description for " + key);
  }
  counts.title[native ? "native" : "derived"]++;
  counts.description.derived++;
  if (dois.length) counts.withDoi++;
  if (!authors.length) counts.withoutAuthor++;
  return {
    url: "https://dblp.org/rec/" + path,
    meta: {
      title, description, ...(title !== full && { full_title: full }),
      ...(titles.length > 1 && { other_titles: titles.filter(t => t !== native) }),
      ...(!native && titles[0] && { source_title: titles[0] }),
      ...(authors.length && { authors }), venue, year, volume, issue, pages,
      ...(dois.length && { doi: dois.length === 1 ? dois[0] : dois }),
    },
  };
}

export async function stream(path: string, definitions: string) {
  const counts = stats();
  const xml = new SaxesParser({ position: false, xmlns: false });
  // Resolve only the character declarations in the pinned local DTD.
  for (const [, name, code] of definitions.matchAll(/<!ENTITY\s+(\w+)\s+"&#(\d+);"\s*>/g))
    xml.ENTITIES[name] = String.fromCodePoint(Number(code));
  let matched = false;
  xml.on("doctype", declaration => { matched = declaration.trim() === 'dblp SYSTEM "' + dtd + '"'; });

  let depth = 0, text = "", output = "";
  let paper: Paper | undefined;
  let nextReport = 500_000;
  xml.on("opentag", ({ name, attributes }) => {
    depth++;
    if (depth === 1 && (name !== "dblp" || !matched)) throw Error("Unexpected DBLP root or DTD");
    if (depth === 2) {
      if (name !== "article" && name !== "inproceedings") counts.other++;
      else if (attributes.publtype?.split(/\s+/).includes("informal")) counts.informal++;
      else {
        counts[name]++;
        const withdrawn = attributes.publtype?.split(/\s+/).includes("withdrawn") ?? false;
        if (withdrawn) counts.withdrawn++;
        paper = { withdrawn, key: attributes.key, kind: name === "article" ? "Journal article" : "Conference paper",
          authors: [], titles: [], dois: [] };
      }
    }
    if (depth === 3) text = "";
  });
  // Inline title elements such as sub, sup and i contribute their text.
  xml.on("text", value => { if (paper && depth >= 3) text += value; });
  xml.on("closetag", ({ name }) => {
    if (paper && depth === 3) {
      const value = name === "ee" ? text.trim() : plain(text);
      if (value) {
        switch (name) {
          case "title": paper.titles.push(value); break;
          case "author": paper.authors.push(value); break;
          case "journal": case "booktitle": paper.venue ??= value; break;
          case "year": case "volume": case "pages": paper[name] ??= value; break;
          case "number": paper.issue ??= value; break;
          case "ee": {
            const doi = /^https?:\/\/(?:dx\.)?doi\.org\/(10\.\d+\/.+)$/i.exec(value)?.[1];
            if (doi && !paper.dois.includes(doi)) paper.dois.push(doi);
          }
        }
      }
    }
    if (paper && depth === 2) {
      output += JSON.stringify(document(paper, counts)) + "\n";
      paper = undefined;
    }
    depth--;
  });

  const gzip = Bun.spawn(["gzip", "-dc", path], { stdout: "pipe", stderr: "inherit" });
  try {
    for await (const chunk of gzip.stdout) {
      xml.write(Buffer.from(chunk).toString("latin1"));
      if (output.length >= 262144) {
        await Bun.stdout.write(output);
        output = "";
        if (counts.article + counts.inproceedings >= nextReport) {
          console.error("Mapped " + (counts.article + counts.inproceedings) + " papers");
          nextReport += 500_000;
        }
      }
    }
    if (await gzip.exited !== 0) throw Error("DBLP decompression failed");
    xml.close();
    if (output) await Bun.stdout.write(output);
    console.error(JSON.stringify(counts));
    return counts;
  } finally {
    if (gzip.exitCode === null) gzip.kill();
  }
}

async function build() {
  const { sha256, labels } = JSON.parse(await Bun.stdin.text());
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) throw Error("Invalid snapshot context");
  if (sha256 !== "0".repeat(64)) {
    const hash = labels["source.sha256"];
    if (Object.entries(identity).every(([key, value]) => labels[key] === value) &&
        (snapshot === initial ? hash === initialHash : /^[0-9a-f]{64}$/.test(hash))) return;
    throw Error("Different release or mapping. Use bun run rebuild to replace the complete snapshot.");
  }

  const local = process.env.DBLP_SOURCE_DIR;
  const scratch = join(import.meta.dir, "../../.scratch");
  await mkdir(scratch, { recursive: true });
  const dir = local || await mkdtemp(join(scratch, "dblp-"));
  try {
    const hash = await verifyInputs(dir, !local);
    const counts = await stream(join(dir, archive), await Bun.file(join(dir, dtd)).text());
    if (!counts.article || !counts.inproceedings ||
        counts.article + counts.inproceedings !== counts.title.native + counts.title.derived)
      throw Error("Incomplete DBLP release");
    // Independent inventory of the initial archive.
    if (snapshot === initial && (counts.article !== 3_477_737 || counts.inproceedings !== 4_006_058 ||
        counts.informal !== 1_076_081 || counts.other !== 4_611_003))
      throw Error("Counts do not match the pinned DBLP release");
    const labels = { ...identity, "source.sha256": hash };
    await Bun.stdout.write(JSON.stringify({ op: "label", labels }) + "\n");
  } finally {
    if (!local) await rm(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) await build();
