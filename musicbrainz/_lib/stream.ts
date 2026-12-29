import { catalog, digest, snapshot } from "./source";

type Metadata = Record<string, string | number | string[] | undefined>;
type RecordRow = { id: number; gid: string; name: string; artist: string; comment: string; aliases: string };
type Facts = { details: (string | null | undefined)[]; meta: Metadata };

export function list(json: string): string[] | undefined {
  const values = JSON.parse(json).filter(Boolean);
  return values.length ? values : undefined;
}

// Titles are plain text in MusicBrainz. Preserve intentional punctuation
// and symbols, including lone angle brackets, in catalog names.
function plain(text: string) {
  return text.replace(/<\/?(?:p|div|span|br|a|ul|ol|li|table|tr|td|th|h[1-6]|script|style|img|em|strong)(?=[\s/>])[^>]*>/gi, " ")
    .replace(/&(?:nbsp|amp|lt|gt|quot|#\d+|#x[0-9a-f]+);/gi, entity => {
      const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " " };
      const name = entity.slice(1, -1).toLowerCase();
      if (named[name]) return named[name];
      const number = Number(name.slice(1).replace(/^x/, "0x"));
      return number > 0 && number <= 0x10ffff ? String.fromCodePoint(number) : " ";
    })
    .replace(/\[\[([^\]]+)\]\]|\{\{([^}]+)\}\}/g, (_, link, template) => link ?? template)
    .replace(/[\s\u0000-\u001f]+/g, " ").trim();
}

function shorten(text: string) {
  if (text.length <= 255) return text;
  const points = Array.from(text);
  if (points.length <= 255) return text;
  const start = points.slice(0, 254).join("");
  return (start.replace(/\s+\S*$/, "") || start) + "…";
}

function comparable(text: string) {
  return text.normalize("NFKC").toLowerCase()
    .replace(/[\u2026.!?'"\x60()[\]{}:;,/\\|_–—-]+/g, " ").replace(/\s+/g, " ").trim();
}

const ambiguous = /^(?:n\/a|na|none|null|undefined|untitled|todo|tbd|placeholder|-+|\.+|[0-9a-f]{8}-[0-9a-f-]{27}|[0-9a-f]{32,64}|[a-z]{0,4}[-_]?\d{4,})$/i;

function fingerprint(meta: Metadata) {
  // Scan and STREAM may serialize object keys in different orders.
  return Bun.SHA256.hash(JSON.stringify(meta, Object.keys(meta).sort()), "hex");
}

async function inventory(base: string, prefix: string, expected: number) {
  const prior = new Map<string, string>();
  let cursor = "";
  do {
    const args = cursor ? ["--cursor", cursor] : [];
    const page = await Bun.$`corpus scan ${base} --meta --limit 4096 --json ${args}`.json();
    for (const { url, meta } of page.items) {
      if (!url.startsWith(prefix) || prior.has(url) || !meta?.title || !meta.description)
        throw new Error("Invalid base record " + url);
      prior.set(url, fingerprint(meta));
    }
    cursor = page.cursor;
  } while (cursor);
  if (prior.size !== expected) throw new Error("Incomplete MusicBrainz base scan");
  return prior;
}

export async function stream<T extends RecordRow>(table: "release" | "release_group", sql: string, map: (row: T) => Facts) {
  const { sha256, labels } = JSON.parse(await Bun.stdin.text());
  const prefix = "https://musicbrainz.org/" + table.replace("_", "-") + "/";
  const existing = sha256 !== "0".repeat(64);
  const previous = labels["source.snapshot"];
  const complete = labels["source.cursor"] === "complete";
  const saved = Number(labels["source.records"]);
  const resume = existing && !complete;
  const after = resume ? Number(labels["source.cursor"]) : 0;
  if (existing) {
    if (!previous || previous > snapshot || !Number.isSafeInteger(saved) || saved <= 0 ||
        (resume && (previous !== snapshot || !Number.isSafeInteger(after) || after <= 0)) ||
        (previous === snapshot && labels["source.sha256"] !== digest))
      throw new Error("Invalid base or changed MusicBrainz pin. Finish any partial snapshot before updating.");
    if (complete && previous === snapshot) return;
  }

  using db = await catalog();
  const { count } = db.query<{ count: number }, []>(`SELECT count(*) AS count FROM ${table}`).get()!;
  if (!count) throw new Error("Empty " + table);
  if (resume && db.query<{ n: number }, [number]>(`SELECT count(*) AS n FROM ${table} WHERE id <= ?`).get(after)?.n !== saved)
    throw new Error("Checkpoint count mismatch");
  // A refresh compares the complete new export with the sealed base. Only
  // initial loads checkpoint mid-file. Never commit a partial set of removals.
  const prior = existing && complete ? await inventory(sha256, prefix, saved) : undefined;
  let records = resume ? saved : 0;
  let changed = 0;
  let derived = 0;
  let shortenedTitles = 0;
  let shortenedDescriptions = 0;
  let buffer = "";
  async function send() {
    await Bun.stdout.write(buffer);
    buffer = "";
  }
  function checkpoint(cursor: string) {
    buffer += JSON.stringify({ op: "label", labels: {
      "source.snapshot": snapshot, "source.sha256": digest,
      "source.records": String(records), "source.cursor": cursor,
    } }) + "\n";
  }
  for (const row of db.query<T, [number]>(sql).iterate(after)) {
    const url = prefix + row.gid;
    const { details, meta } = map(row);
    const artist = plain(row.artist);
    const name = plain(row.name);
    let title = name;
    if (!name || ambiguous.test(name) || !comparable(name)) {
      const kind = table === "release" ? "Release" : "Release group";
      title = name && name === artist ? name + " (" + kind + ")" : (name || kind) + " · " + artist;
      derived++;
    }
    const summary = plain(details.filter(Boolean).join(" · "));
    const description = shorten(summary);
    const compact = shorten(title);
    if (title !== compact) shortenedTitles++;
    if (summary !== description) shortenedDescriptions++;
    title = compact;
    if (!artist || !title || ambiguous.test(title) || !description || comparable(title) === comparable(description))
      throw new Error("Invalid title, artist credit or description for " + url);
    const aliases = [...new Set(list(row.aliases))].filter(alias => alias !== name);
    const metadata = {
      title, description, artist,
      original_title: name && name !== title ? name : undefined,
      aliases: aliases.length ? aliases : undefined,
      disambiguation: row.comment || undefined,
      ...meta,
    };
    if (!prior || prior.get(url) !== fingerprint(metadata)) {
      buffer += JSON.stringify({ url, meta: metadata }) + "\n";
      changed++;
    }
    prior?.delete(url);
    records++;
    if (!prior && records % 500_000 === 0 && records < count) {
      checkpoint(String(row.id));
      buffer += '{"op":"flush"}\n';
      await send();
      console.error(table, records, "of", count);
    } else if (buffer.length >= 262144) await send();
  }
  if (records !== count) throw new Error(`${table}: mapped ${records} of ${count}`);
  if (prior) for (const url of prior.keys()) {
    buffer += JSON.stringify({ op: "delete", url }) + "\n";
    if (buffer.length >= 262144) await send();
  }
  checkpoint("complete");
  await send();
  const mapped = records - (resume ? saved : 0);
  console.error(JSON.stringify({ table, snapshot, records, changed, deleted: prior?.size ?? 0,
    title: { native: mapped - derived, derived, shortened: shortenedTitles, missing: 0 },
    description: { native: 0, derived: mapped, shortened: shortenedDescriptions, missing: 0 } }));
}
