import pin from "./release.json";
import { partitions } from "./source";

type Application = {
  application_number: string;
  sponsor_name: string;
  products?: {
    product_number: string;
    brand_name: string;
    dosage_form: string;
    route?: string;
    marketing_status: string;
    active_ingredients?: { name: string; strength?: string }[];
  }[];
  submissions?: {
    submission_type: string;
    submission_number: string;
    submission_status?: string;
    submission_status_date?: string;
    submission_class_code_description?: string;
  }[];
};

const counts = {
  title: { native: 0, derived: 0, missing: 0, shortened: 0 },
  description: { native: 0, derived: 0, missing: 0, shortened: 0 },
};

function preview(field: keyof typeof counts, value: string, id: string) {
  const stats = counts[field];
  const points = Array.from(value.trim().replace(/\s+/gu, " "));
  let text = points.join("");
  if (points.length > 255) {
    text = points.slice(0, 255).join("").replace(/\s*\S*$/u, "") + "…";
    stats.shortened++;
  }
  if (!text || text === "…" || text === id || /<[^>]+>/u.test(text)) {
    stats.missing++;
    throw new Error(`Invalid ${field} for ${id}`);
  }
  stats.derived++;
  return text;
}

function documentFor(row: Application) {
  const { application_number: id, sponsor_name: sponsor } = row;
  const match = /^(ANDA|NDA|BLA)(\d{5,6})$/.exec(id);
  if (!match || !sponsor?.trim()) throw new Error(`Invalid application or sponsor: ${id}`);
  const number = match[2].padStart(6, "0");
  const products = (row.products ?? []).map(p => ({
    number: p.product_number,
    name: p.brand_name,
    form: p.dosage_form,
    route: p.route,
    marketing_status: p.marketing_status,
    ingredients: p.active_ingredients?.map(({ name, strength }) => ({ name, strength })),
  }));
  const submissions = (row.submissions ?? []).map(s => ({
    type: s.submission_type,
    number: s.submission_number,
    status: s.submission_status,
    date: s.submission_status_date?.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3"),
    classification: s.submission_class_code_description,
  })).sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"));

  const names = [...new Set(products.map(p => p.name))];
  const ingredients = [...new Set(products.flatMap(p => p.ingredients?.map(i => i.name) ?? []))];
  const title = preview("title", `${id} · ${names.join(", ") || "FDA application"}`, id);
  const details = [`Sponsor: ${sponsor}.`];
  if (ingredients.length) details.push(`Active ingredients: ${ingredients.join(", ")}.`);
  if (!products.length) details.push("No products listed in this release.");
  if (!submissions.length) details.push("No submissions listed in this release.");
  else details.push(`${submissions.length} submission${submissions.length === 1 ? "" : "s"} on file.`);
  const description = preview("description", details.join(" "), id);
  if (title === description) throw new Error(`Duplicate title and description for ${id}`);
  return {
    url: `https://www.accessdata.fda.gov/scripts/cder/daf/index.cfm?event=overview.process&ApplNo=${number}`,
    meta: { title, description, application: id, number, sponsor, products, submissions },
  };
}

async function scan(snapshot: string, labels: Record<string, string>) {
  const saved = new Map<string, unknown>();
  if (!/^[a-f0-9]{64}$/.test(snapshot)) throw new Error("Invalid STREAM snapshot");
  if (snapshot === "0".repeat(64)) return saved;
  if (!labels["source.date"] || pin.export_date < labels["source.date"]) {
    throw new Error("Missing baseline date or older Drugs@FDA release");
  }
  let cursor = "";
  do {
    const args = cursor ? ["--cursor", cursor] : [];
    const page = await Bun.$`corpus scan ${snapshot} --meta --limit 4096 --json ${args}`.json();
    for (const { url, meta } of page.items) {
      if (!meta?.application || saved.has(url)) throw new Error(`Invalid saved application: ${url}`);
      saved.set(url, meta);
    }
    cursor = page.cursor;
  } while (cursor);
  if (saved.size !== Number(labels["source.records"])) throw new Error("Incomplete Drugs@FDA scan");
  return saved;
}

const { sha256, labels } = JSON.parse(await Bun.stdin.text());
const saved = await scan(sha256, labels);
const seen = new Set<string>();
const changes: ReturnType<typeof documentFor>[] = [];
let added = 0;
try {
  for await (const rows of partitions(pin)) {
    for (const row of rows) {
      const doc = documentFor(row);
      if (seen.has(doc.url)) throw new Error(`Duplicate application: ${doc.url}`);
      seen.add(doc.url);
      // Stored JSON omits undefined fields and may reorder object keys.
      if (!saved.has(doc.url)) added++;
      if (!Bun.deepEquals(saved.get(doc.url), doc.meta)) changes.push(doc);
      saved.delete(doc.url);
    }
  }
  if (!seen.size || seen.size !== pin.total_records) throw new Error("Application count mismatch");
} finally {
  console.error(JSON.stringify({ applications: seen.size, metadata: counts }));
}

// Only a complete release can establish which URLs disappeared.
console.error(JSON.stringify({ added, updated: changes.length - added, deleted: saved.size }));
if (changes.length || saved.size) {
  for (const doc of changes) await Bun.stdout.write(JSON.stringify(doc) + "\n");
  for (const url of saved.keys()) await Bun.stdout.write(JSON.stringify({ op: "delete", url }) + "\n");
  const source = { "source.date": pin.export_date, "source.records": String(seen.size) };
  await Bun.stdout.write(JSON.stringify({ op: "label", labels: source }) + "\n");
}
