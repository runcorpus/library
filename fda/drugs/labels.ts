import { rename } from "node:fs/promises";
import { cache, plain } from "../_lib/common";
import { doc, openFDAParts, rows, type Release } from "../_lib/snapshot";

export const labelPrefix = "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=";
type Label = {
  set_id: string;
  id: string;
  effective_time: string;
  version: string;
  spl_product_data_elements?: string[];
  openfda?: Record<string, string[]>;
};
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// Project only identifiers and structured facts. Never copy the label's
// narrative sections, display panels or package artwork into the index.
function project(row: Label) {
  const { id, set_id, effective_time } = row;
  // Some publisher versions have more than 20 digits. Keep them lossless.
  const version = row.version;
  if (!uuid.test(set_id) || !uuid.test(id) || !/^\d+$/.test(row.version) ||
      typeof version !== "string" || !/^\d+$/.test(effective_time))
    throw new Error("Invalid label revision " + id);
  const keys = [
    "brand_name", "generic_name", "manufacturer_name", "product_type", "route",
    "substance_name", "unii", "product_ndc", "package_ndc", "application_number",
  ] as const;
  const info: Partial<Record<typeof keys[number], string[]>> = {};
  for (const key of keys) {
    const values = row.openfda?.[key];
    if (values?.length) info[key] = values;
  }
  // Older submissions often lack harmonized names. Use only the opening
  // product terms, never infer a brand or ingredient from unstructured prose.
  const terms = !info.brand_name && !info.generic_name
    ? plain(row.spl_product_data_elements?.[0] ?? "").split(/\s+/).slice(0, 8).join(" ")
    : undefined;
  return { set_id: set_id.toLowerCase(), id, version, effective_time, terms, ...info };
}

type Summary = ReturnType<typeof project>;

// A source-relative position and release date are part of the checkpoint.
// Reuse only whole, validated ZIPs, even when an import stops mid-archive.
async function summaries(part: Release) {
  const key = [part.digest, part.date, part.total, part.offset, part.count].join("-");
  const path = cache + "/labels/" + part.offset + ".json";
  const file = Bun.file(path);
  if (await file.exists()) {
    try {
      const { payload, checksum } = await file.json();
      if (Bun.SHA256.hash(key + payload, "hex") === checksum) {
        const saved: Summary[] = JSON.parse(payload);
        if (saved.length === part.count) return saved;
      }
    } catch {
      console.error("Rebuilding damaged label cache", path);
    }
  }
  const list: Summary[] = [];
  for await (const row of rows<Label>(part)) list.push(project(row));
  const payload = JSON.stringify(list);
  const tmp = path + "." + crypto.randomUUID();
  await Bun.write(tmp, JSON.stringify({ payload, checksum: Bun.SHA256.hash(key + payload, "hex") }));
  await rename(tmp, path);
  return list;
}

export async function* labels(parts: Release[]) {
  const latest = new Map<string, Summary>();
  let count = 0;
  for (const part of parts) {
    for (const record of await summaries(part)) {
      count++;
      const prior = latest.get(record.set_id);
      if (prior) {
        const previous = BigInt(prior.version);
        const next = BigInt(record.version);
        if (previous === next) throw new Error("Tied label versions for " + record.set_id);
        if (previous > next) continue;
      }
      latest.set(record.set_id, record);
    }
    console.error(JSON.stringify({ labelRows: count, labelSets: latest.size }));
  }
  for (const record of latest.values()) {
    const { brand_name, generic_name, manufacturer_name, product_type, route, set_id, effective_time, version } = record;
    const name = brand_name?.[0] || generic_name?.[0] || record.terms || "SPL " + set_id;
    yield doc(
      labelPrefix + set_id,
      name + " · Drug label " + version,
      [manufacturer_name?.[0], product_type?.[0], route?.join(", "), "SPL effective time " + effective_time]
        .filter(Boolean).join(" · "),
      { source: "Drug labeling", ...record },
    );
  }
}

export async function labelSource() {
  // Project each downloaded ZIP before checking the next one. On a partial
  // change the remaining partitions can use their validated summaries.
  const release = await openFDAParts("drug/label", async (part) => { await summaries(part); });
  return { release, documents: labels(release.parts) };
}
