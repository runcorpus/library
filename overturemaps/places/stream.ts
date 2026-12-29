import { comparison, monthly, placeId, useChangelog } from "./refresh";
import { decodeHTML } from "entities";
import { changes, manifest, readPart, release, rows, type Select } from "./source";

type Names = { primary?: string; common?: Record<string, string>; rules?: { value: string }[] };
type Source = { dataset: string; provider: string; license: string; property: string; record_id?: string };
export type Place = {
  id: string;
  geometry: { type: string; coordinates: [number, number] };
  names?: Names;
  brand?: { names?: Names };
  addresses?: { freeform?: string; locality?: string; region?: string; country?: string; postcode?: string }[];
  taxonomy?: { primary?: string; alternates?: string[] };
  basic_category?: string;
  operating_status?: string;
  confidence?: number;
  sources: Source[];
};

const cdla = new Set(["meta", "Microsoft", "PinMeTo", "Krick", "RenderSEO", "DAC",
  "BrightQuery", "Birdeye", "Uberall", "OpenTravel", "Overture", "Overture-signals"]);
function checkSource(s: Source) {
  const expected = s.dataset === "Foursquare" ? "Apache-2.0" :
    s.dataset === "AllThePlaces" ? "CC0-1.0" : cdla.has(s.dataset) ? "CDLA-Permissive-2.0" : "";
  const provider = s.dataset === "Overture-signals" ? "overture" : s.dataset.toLowerCase();
  if (!expected || expected !== s.license || provider !== s.provider)
    throw Error("Review provider and license " + [s.dataset, s.provider, s.license].join(" / "));
}

function clean(s = "") {
  if (!s) return "";
  if (s.includes("&")) s = decodeHTML(s).replace(/&(?:nbsp|amp|lt|gt|quot|#\d+|#x[0-9a-f]+);/gi, " ");
  return s.replace(/<\/?[a-z][^>]*>|\[\[|\]\]|\{\{|\}\}/gi, " ")
    .replace(/[\s\p{Cc}]+/gu, " ").trim();
}

function comparable(s: string) {
  return s.normalize("NFKC").toLowerCase().replace(/[….!?'"`()[\]{}:;,/\\|_–—-]+/g, " ").replace(/\s+/g, " ").trim();
}

function shorten(s: string) {
  if (s.length <= 255) return s;
  const points = Array.from(s);
  if (points.length <= 255) return s;
  const cut = points.slice(0, 254).join("");
  return (cut.replace(/\s+\S*$/, "") || cut) + "…";
}

export const urlPrefix = "https://explore.overturemaps.org/?feature=places.place.";
const placeholder = /^(?:n\/a|na|none|null|undefined|untitled|todo|tbd|placeholder|unknown|[a-f\d]{8}-[a-f\d-]{27}|[a-f\d]{32,64}|[a-z]{0,4}[-_]?\d{4,})$/i;
export function documentFor(p: Place) {
  const [longitude, latitude] = p.geometry.coordinates;
  if (!placeId.test(p.id) || p.geometry.type !== "Point" ||
      !Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180)
    throw Error("Invalid place ID or point " + p.id);

  for (const s of p.sources) checkSource(s);
  const source = p.sources.find(s => s.property === "");
  if (!source || p.addresses && p.addresses.length > 1) throw Error("Review source or addresses " + p.id);
  const statusSource = p.sources.find(s => s.property === "/properties/operating_status");
  const address = p.addresses?.[0];
  const street = clean(address?.freeform), locality = clean(address?.locality);
  const region = clean(address?.region), country = clean(address?.country), postcode = clean(address?.postcode);
  const location = [street, locality, region, postcode, country].filter(Boolean).join(", ");
  const point = "latitude " + latitude + ", longitude " + longitude;
  const categories = [...new Set([p.taxonomy?.primary, p.basic_category, ...p.taxonomy?.alternates ?? []]
    .map(c => clean(c?.replaceAll("_", " "))).filter(Boolean))];
  const kind = categories[0] || "Place";
  const primary = clean(p.names?.primary);
  const aliases = [...new Set([p.brand?.names?.primary, ...Object.values(p.names?.common ?? {}),
    ...p.names?.rules?.map(rule => rule.value) ?? []].map(s => clean(s)).filter(s => s && s !== primary))];
  const native = /[\p{L}\p{N}]/u.test(primary) && !placeholder.test(primary);
  const name = native ? primary : kind + " at " + (location || point);
  const title = shorten(name);
  if (primary && primary !== title) aliases.push(primary);
  const status = p.operating_status?.replaceAll("_", " ");
  const summary = [status, kind, location && (street || locality) ? location : [location, point].filter(Boolean).join(" · ")]
    .filter(Boolean).join(" · ");
  const brief = shorten(summary);
  const normalized = comparable(title);
  const repeat = comparable(brief) === normalized ||
    ((brief !== summary || title !== name) && comparable(summary) === comparable(name));
  const description = repeat ? "Location at " + point : brief;
  if (!normalized || repeat && comparable(description) === normalized ||
      Array.from(title).length > 255 || Array.from(description).length > 255)
    throw Error("Invalid title or description " + p.id);

  // The description already carries the primary category and address. Keep
  // the full searchable values separately whenever the summary lost text.
  const otherCategories = repeat ? categories : categories.slice(1);
  const meta = {
    title, description, latitude, longitude,
    ...(aliases.length && { aliases }),
    ...(otherCategories.length && { other_categories: otherCategories }),
    ...(description !== summary && location && { address: location }),
    confidence: p.confidence ?? undefined,
    source: source.dataset, source_id: source.record_id ?? undefined,
    ...(statusSource && (statusSource.dataset !== source.dataset || statusSource.record_id !== source.record_id)
      && { status_source: statusSource.dataset, status_source_id: statusSource.record_id }),
  };
  return { doc: { url: urlPrefix + p.id, meta }, native, shortTitle: name !== title, shortDescription: !repeat && summary !== brief };
}

type Context = { sha256: string; labels: Record<string, string> };
type Partition = { count: number; read: (select?: Select) => AsyncIterable<Record<string, unknown>[]> };

export async function stream({ sha256, labels }: Context, parts: Partition[], feed = changes) {
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw Error("Invalid snapshot");
  const fresh = sha256 === "0".repeat(64);
  const previous = labels["source.release"];
  const before = Number(labels["source.count"]);
  const refresh = !fresh && previous !== release;
  const start = fresh || refresh ? 0 : Number(labels["source.next"]);
  let count = parts.slice(0, start).reduce((n, part) => n + part.count, 0);
  if (!fresh && (labels["source.mapping"] !== "places-v1" || !previous ||
      !Number.isInteger(start) || start < 0 || start > parts.length ||
      (!refresh && (count !== before ||
        labels["source.complete"] !== String(start === parts.length))) ||
      (refresh && (previous >= release || !Number.isSafeInteger(before) || before < 0 || labels["source.complete"] !== "true"))))
    throw Error("Incompatible or incomplete Places base. Resume the pinned release or rebuild.");
  if (start === parts.length) return;

  // Snapshots made before changelog support were fully reconciled.
  const reconciled = labels["source.reconciled"] ?? previous;
  const incremental = refresh && useChangelog(previous, reconciled);
  const total = parts.reduce((n, part) => n + part.count, 0);
  const delta = incremental ? await monthly(feed(), before, total, urlPrefix) : undefined;
  const prior = refresh && !delta ? await comparison(sha256, before, urlPrefix) : undefined;
  const update = delta ?? prior;
  let output = "";
  const write = async () => {
    await Bun.stdout.write(output);
    output = "";
  };
  try {
    for (let i = start; i < parts.length; i++) {
      const title = { native: 0, derived: 0, shortened: 0, missing: 0 };
      const description = { native: 0, derived: 0, shortened: 0, missing: 0 };
      let unchanged = 0, deleted = 0;
      const pending = delta?.pending ?? 0;
      const batches = delta && pending === 0 ? [] : parts[i].read(delta?.select);
      for await (const batch of batches) {
        for (const row of batch) {
          const place = row as Place;
          const result = documentFor(place);
          title[result.native ? "native" : "derived"]++;
          if (result.shortTitle) title.shortened++;
          description.derived++;
          if (result.shortDescription) description.shortened++;
          if (prior && !prior.changed(place.id, result.doc.meta)) unchanged++;
          else output += JSON.stringify(result.doc) + "\n";
          if (output.length >= 262144) await write();
        }
      }
      const expected = delta ? pending - delta.pending : parts[i].count;
      if (description.derived !== expected) throw Error("Incomplete partition " + i);
      count += parts[i].count;
      const complete = i + 1 === parts.length;
      if (update && complete) {
        for (const deletion of update.removed()) {
          output += JSON.stringify(deletion) + "\n";
          if (output.length >= 262144) await write();
          deleted++;
        }
      }
      const skipped = parts[i].count - description.derived;
      console.error(JSON.stringify({ part: i, count, title, description, skipped, unchanged, deleted }));
      // Keep refreshes atomic so an interruption cannot lose the deletion set.
      if (update && !complete) continue;
      output += JSON.stringify({ op: "label", labels: {
        "source.release": release, "source.mapping": "places-v1", "source.count": String(count),
        "source.reconciled": incremental ? reconciled : release,
        "source.next": String(i + 1), "source.complete": String(complete),
      } }) + "\n";
      if (!complete) output += '{"op":"flush"}\n';
      await write();
    }
  } finally {
    update?.close();
  }
}

if (import.meta.main) {
  const { sha256, labels } = JSON.parse(await Bun.stdin.text());
  const files = await manifest();
  await stream({ sha256, labels }, files.map((file, i) => ({
    count: rows[i], read: select => readPart(file, rows[i], undefined, select),
  })));
}
