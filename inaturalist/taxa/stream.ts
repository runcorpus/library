import { normalizeComparable } from "../../check-corpus";
import { release, source, taxonomy, type Taxon } from "./sources";
import { articles, lead } from "./wikipedia";

const prefix = "https://www.inaturalist.org/taxa/";
type Labels = Record<string, string>;

function lineage(row: Taxon, taxa: Taxon[]) {
  if (!row.ancestry) return [];
  // Keep the published path, even if a parent's own ancestry has since changed.
  return row.ancestry.split("/").map(key => {
    const ancestor = taxa[Number(key)];
    if (!ancestor || ancestor === row) throw Error("Invalid ancestor " + key + " for " + row.id);
    return ancestor;
  });
}

function document(row: Taxon, taxa: Taxon[], html?: string) {
  const ancestors = lineage(row, taxa);
  const kingdom = ancestors.find(a => a.rank === "kingdom")?.name;
  const article = html && lead(html, row.name, row.rank, kingdom);
  const status = row.active ? "active" : "inactive";
  const title = row.active ? row.name : row.name + " (inactive)";
  const rank = row.rank[0].toUpperCase() + row.rank.slice(1);
  const groups = ancestors.filter(a => ["kingdom", "class", "order", "family"].includes(a.rank)).reverse();
  if (!groups.length && ancestors.length) groups.push(ancestors.at(-1)!);
  const summary = [rank, ...groups.map(a => a.rank + " " + a.name)];
  if (row.english && row.english.toLowerCase() !== row.name.toLowerCase()) summary.unshift(row.english);
  let description = summary.join(" · ");
  if (row.id === 48460) description = "Root of the iNaturalist taxonomic tree";
  // Some unplaced historical entries have a number or fragment for rank.
  // Preserve that field verbatim without presenting it as a classification.
  else if (!ancestors.length) description = "No recorded ancestry in the iNaturalist taxonomy";
  description += " · #" + row.id;
  const chars = Array.from(description);
  if (chars.length > 255) {
    const space = chars.lastIndexOf(" ", 254);
    description = chars.slice(0, space > 0 ? space : 254).join("").trimEnd() + "…";
  }
  if (!normalizeComparable(title) || Array.from(title).length > 255 || !description ||
      normalizeComparable(title) === normalizeComparable(description) ||
      /^(?:n\/a|na|none|null|undefined|untitled|todo|tbd|placeholder|[-.]+|\d+)$/i.test(title))
    throw Error("Invalid preview for taxon " + row.id);
  return {
    url: prefix + row.id,
    meta: {
      title, description, id: String(row.id), rank: row.rank, status,
      ancestry: row.ancestry || undefined,
      lineage: ancestors.length ? ancestors.map(a => a.rank + " " + a.name) : undefined,
      commonNames: row.common && [...new Set(row.common)],
      wikipedia: article ? article.url : undefined,
    },
    body: article ? { filetype: "txt", data_type: "text/plain", data: article.data } : undefined,
  };
}

// A new ZIM refreshes matching bodies even when the credited URL
// stays the same. On the same ZIM the mapping is deterministic.
function fingerprint(meta: object) {
  return Bun.SHA256.hash(JSON.stringify(meta, Object.keys(meta).sort()), "hex");
}

async function previous(sha256: string, count: number) {
  const saved = new Map<number, string>();
  let cursor = "";
  do {
    const args = cursor ? ["--cursor", cursor] : [];
    const page = await Bun.$`corpus scan ${sha256} --meta --limit 4096 --json ${args}`.json();
    for (const { url, meta } of page.items) {
      const id = Number(meta?.id);
      if (!Number.isSafeInteger(id) || url !== prefix + id || saved.has(id)) throw Error("Invalid base URL " + url);
      saved.set(id, fingerprint(meta));
    }
    cursor = page.cursor;
  } while (cursor);
  if (saved.size !== count) throw Error("Incomplete base scan");
  return saved;
}

export async function stream(pins: typeof release) {
  const { sha256, labels }: { sha256: string; labels: Labels } = JSON.parse(await Bun.stdin.text());
  if (!/^[0-9a-f]{64}$/.test(sha256) || !labels) throw Error("Invalid STREAM context");
  const identity: Labels = {
    "source.mapping": "inaturalist-taxa-3",
    "source.snapshot": pins.taxonomy.date, "source.sha256": pins.taxonomy.sha256,
    "source.names_date": pins.names.date, "source.names_sha256": pins.names.sha256,
    "source.wikipedia_month": pins.wiki.month, "source.wikipedia_sha256": pins.wiki.sha256,
    "source.records": String(pins.taxonomy.rows),
  };
  let resume = false, saved: Map<number, string> | undefined;
  if (sha256 !== "0".repeat(64)) {
    const complete = labels["source.complete"] === "true" && labels["source.cursor"] === labels["source.records"];
    if (Object.entries(identity).every(([k, v]) => labels[k] === v)) {
      if (complete && labels["source.passages"] === String(pins.passages)) return;
      if (labels["source.complete"] !== "false" || labels["source.cursor"] !== String(pins.taxonomy.inactive))
        throw Error("Unexpected taxonomy checkpoint");
      resume = true;
    } else {
      const dates = ["source.snapshot", "source.names_date", "source.wikipedia_month"];
      if (!complete || labels["source.mapping"] !== identity["source.mapping"] ||
          !dates.every(k => labels[k] <= identity[k]) || !dates.some(k => labels[k] < identity[k]))
        throw Error("Incompatible base. Finish the previous release or rebuild.");
      saved = await previous(sha256, Number(labels["source.records"]));
    }
  }

  const taxa = await taxonomy(pins);
  const names = new Map<string, number[]>();
  let mapped = resume ? pins.taxonomy.inactive : 0;
  let output = "", emitted = 0, deleted = 0, passages = 0, withCommon = 0;
  function checkpoint(complete: boolean) {
    const labels = { ...identity, "source.complete": String(complete), "source.cursor": String(mapped),
      "source.passages": String(passages) };
    return JSON.stringify({ op: "label", labels }) + "\n";
  }
  async function write(line: string) {
    output += line;
    if (output.length >= 256 * 1024) {
      await Bun.stdout.write(output);
      output = "";
    }
  }
  async function emit(row: Taxon, html?: string) {
    const doc = document(row, taxa, html);
    if (doc.body) passages++;
    if (row.common) withCommon++;
    if (!saved || saved.get(row.id) !== fingerprint(doc.meta) ||
        (doc.body && labels["source.wikipedia_sha256"] !== pins.wiki.sha256)) {
      await write(JSON.stringify(doc) + "\n");
      emitted++;
    }
    saved?.delete(row.id);
    if (++mapped % 100_000 === 0) console.error("Mapped", mapped, "taxa with", passages, "Wikipedia leads");
  }

  // Inactive IDs are complete without Wikipedia.
  for (const row of taxa) {
    if (!row) continue;
    if (row.active) {
      const key = row.name.replaceAll(" ", "_");
      const ids = names.get(key);
      if (ids) ids.push(row.id);
      else names.set(key, [row.id]);
    } else if (!resume) await emit(row);
  }
  if (!resume && !saved) {
    if (mapped !== pins.taxonomy.inactive) throw Error("Incomplete inactive partition");
    await Bun.stdout.write(output + checkpoint(false) + '{"op":"flush"}\n');
    output = "";
  }

  await source(pins.wiki, async path => {
    const seen = new Set<number>();
    for (const { ids, html } of articles(path, names)) {
      // A species can have the same name as its species complex. Let
      // the taxobox distinguish ranks, but never guess between peers.
      for (const id of ids) {
        if (ids.some(other => other !== id && taxa[other].rank === taxa[id].rank)) continue;
        if (seen.has(id)) throw Error("Duplicate Wikipedia path for " + id);
        seen.add(id);
        await emit(taxa[id], html);
      }
    }
    for (const row of taxa) if (row?.active && !seen.has(row.id)) await emit(row);
  });
  if (mapped !== pins.taxonomy.rows || passages !== pins.passages)
    throw Error("Unexpected taxonomy or Wikipedia join counts: " + JSON.stringify({ mapped, passages }));
  if (saved) for (const id of saved.keys()) {
    await write(JSON.stringify({ op: "delete", url: prefix + id }) + "\n");
    deleted++;
  }
  await Bun.stdout.write(output + checkpoint(true));
  console.error(JSON.stringify({ resume, mapped, emitted, deleted, passages, withCommon }));
}

if (import.meta.main) await stream(release);
