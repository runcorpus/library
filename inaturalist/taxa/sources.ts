import { parse } from "csv-parse";
import { closeSync, openSync, readSync } from "node:fs";
import { mkdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

// The two rolling URLs are overwritten independently. Review new exports
// together, including the common-name join and the previous release counts.
export const release = {
  passages: 375_423,
  taxonomy: {
    date: "2026-12-27", rows: 1_686_511, inactive: 238_363,
    url: "https://inaturalist-open-data.s3.amazonaws.com/taxa.csv.gz",
    sha256: "ea7a3ff03529ddfe5628c5f5d19e0dcf05bab873e1f92330319081d9a09ed019",
  },
  names: {
    date: "2026-12-01", files: 1_217, rows: 1_817_881,
    url: "https://www.inaturalist.org/taxa/inaturalist-taxonomy.dwca.zip",
    sha256: "e7901520bc36329dc3f8f24fb9175b729b832252576e8e619ce4cd28271b2961",
  },
  wiki: {
    month: "2026-09",
    url: "https://download.kiwix.org/zim/wikipedia/wikipedia_en_all_mini_2026-09.zim",
    sha256: "350d8956ee3d7abe2839c464c3a983f93d6934a16c7f04b10715b49439dfd349",
  },
};

export type Taxon = {
  id: number; name: string; rank: string; ancestry: string; active: boolean; common?: string[]; english?: string;
};

// The ZIM directory requires random access. Keep one file per source while
// needed, leaving interrupted transfers available for curl to continue.
export async function source<T>(pin: { url: string; sha256: string }, read: (path: string) => Promise<T>) {
  const local = process.env.INAT_SOURCE_DIR;
  const dir = local || join(import.meta.dir, "../../.scratch/inaturalist-taxa");
  const path = join(dir, local ? pin.url.split("/").at(-1)! : pin.sha256 + ".part");
  if (!local) {
    await mkdir(dir, { recursive: true });
    await Bun.$`curl -fsSL --retry 4 --retry-all-errors --connect-timeout 30 --speed-time 90 --speed-limit 1024 -C - -o ${path} ${pin.url}`;
  }
  const hash = new Bun.CryptoHasher("sha256");
  const fd = openSync(path, "r");
  try {
    const chunk = Buffer.allocUnsafe(2 * 1024 * 1024);
    let n: number;
    while ((n = readSync(fd, chunk, 0, chunk.length, null))) hash.update(chunk.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  if (hash.digest("hex") !== pin.sha256) {
    if (!local) await unlink(path);
    throw Error("SHA-256 mismatch. Check the release pin for " + pin.url);
  }
  try {
    return await read(path);
  } finally {
    if (!local) await unlink(path);
  }
}

async function rows(command: string[], delimiter: string, read: (fields: string[]) => void) {
  const child = Bun.spawn(command, { stderr: "inherit" });
  try {
    const parser = parse({ delimiter, quote: delimiter === "\t" ? false : '"', on_record(fields: string[]) {
      read(fields);
      return null;
    } });
    await pipeline(child.stdout, parser);
    if (await child.exited) throw Error("Failed to extract " + command[0]);
  } finally {
    if (child.exitCode === null) child.kill();
  }
}

function clean(name: string) {
  // The vernacular files contain Windows-1252 apostrophes decoded as
  // U+0092 and stray control codes in three Chinese and Czech names.
  const value = name.replace(/<\/?i>/gi, "").replace(/\u0092/g, "’")
    .replace(/[\u0003-\u0005\u001c\u008e]/g, "").replace(/\s+/gu, " ").trim();
  if (!value || /\p{Cc}|[<>]|\[\[|\{\{|&(?:#\d+|\w+);/u.test(value)) throw Error("Invalid taxon name " + name);
  return value;
}

export async function taxonomy(pins: typeof release) {
  const taxa: Taxon[] = [];
  let records = 0, inactive = 0;
  await source(pins.taxonomy, async path => {
    let header = true;
    await rows(["gzip", "-dc", path], "\t", fields => {
      if (header) {
        if (fields.join(" ") !== "taxon_id ancestry rank_level rank name active") throw Error("Unexpected taxonomy header");
        header = false;
        return;
      }
      const [key, ancestry, , rank, name, status] = fields;
      const id = Number(key);
      if (!Number.isSafeInteger(id) || id <= 0 || id >= 2 ** 32 - 1 || taxa[id] || !rank ||
          (ancestry && !/^\d+(\/\d+)*$/.test(ancestry)) || !["true", "false"].includes(status))
        throw Error("Invalid taxonomy row " + key);
      taxa[id] = { id, name: clean(name), rank, ancestry, active: status === "true" };
      records++;
      if (status === "false") inactive++;
    });
    if (records !== pins.taxonomy.rows || inactive !== pins.taxonomy.inactive) throw Error("Taxonomy count mismatch");
  });

  let files = 0, names = 0;
  await source(pins.names, async path => {
    const eml = await Bun.$`unzip -p ${path} eml.xml`.text();
    if (!eml.includes("<pubDate>" + pins.names.date + "</pubDate>")) throw Error("Wrong Darwin Core release");
    // Read all lexicons. Never emit contributor, locality or free-text source columns.
    await rows(["unzip", "-p", path, "VernacularNames-*.csv"], ",", fields => {
      const [key, name] = fields;
      if (key === "id") {
        if (fields.join(",") !== "id,vernacularName,language,locality,countryCode,source,lexicon,contributor,created")
          throw Error("Unexpected vernacular header");
        files++;
        return;
      }
      const taxon = taxa[Number(key)];
      if (!taxon) throw Error("Unresolved vernacular taxon " + key);
      const value = clean(name);
      (taxon.common ??= []).push(value);
      if (fields[2] === "en") taxon.english ??= value;
      names++;
    });
    if (files !== pins.names.files || names !== pins.names.rows) throw Error("Vernacular inventory mismatch");
  });
  console.error("Taxa:", records, "inactive:", inactive, "vernacular names:", names);
  return taxa;
}
