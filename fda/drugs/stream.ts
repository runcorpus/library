import { labelPrefix, labelSource } from "./labels";
import { letters, listings, shortages, substances } from "./records";
import { doc, input, openFDA, reconcileSources } from "../_lib/snapshot";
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

async function* applications() {
  let total = 0;
  try {
    for await (const rows of partitions(pin)) {
      for (const row of rows) {
        total++;
        yield documentFor(row);
      }
    }
    if (!total || total !== pin.total_records) throw new Error("Application count mismatch");
  } finally {
    console.error(JSON.stringify({ applications: total, metadata: counts }));
  }
}

async function* products(orangeBook: { path: string }) {
  const files = await new Bun.Archive(await Bun.file(orangeBook.path).bytes()).files();
  async function table(name: string, header: string) {
    const file = files.get(name + ".txt");
    if (!file) throw new Error("Missing " + name);
    const lines = (await file.text()).trimEnd().split(/\r?\n/);
    if (lines.shift() !== header || !lines.length) throw new Error("Unexpected Orange Book table " + name);
    const width = header.split("~").length;
    return lines.map((line) => {
      const cols = line.split("~");
      if (cols.length !== width) throw new Error("Malformed " + name + " row");
      return cols;
    });
  }

  const key = (row: string[]) => row.slice(0, 3).join("-");
  const patents = Map.groupBy(
    await table(
      "patent",
      "Appl_Type~Appl_No~Product_No~Patent_No~Patent_Expire_Date_Text~Drug_Substance_Flag~Drug_Product_Flag~Patent_Use_Code~Delist_Flag~Submission_Date",
    ),
    key,
  );
  const exclusivity = Map.groupBy(
    await table("exclusivity", "Appl_Type~Appl_No~Product_No~Exclusivity_Code~Exclusivity_Date"),
    key,
  );
  const data = await table(
    "products",
    "Ingredient~DF;Route~Trade_Name~Applicant~Strength~Appl_Type~Appl_No~Product_No~TE_Code~Approval_Date~RLD~RS~Type~Applicant_Full_Name",
  );
  for (const row of data) {
    const [
      ingredient,
      form,
      brand,
      shortName,
      strength,
      type,
      number,
      product,
      te,
      approval,
      reference,
      standard,
      category,
      fullName,
    ] = row;
    const id = key(row.slice(5));
    if (!/^[AN]-\d{6}-\d{3}$/.test(id)) throw new Error("Invalid product " + id);
    const application = (type === "A" ? "ANDA" : "NDA") + number;
    const applicant = fullName || shortName;
    const url =
      "https://www.accessdata.fda.gov/scripts/cder/ob/results_product.cfm?Appl_Type=" +
      type +
      "&Appl_No=" +
      number +
      "#product-" +
      product;
    yield doc(
      url,
      application + " product " + product + " · " + (brand || ingredient),
      [applicant, ingredient, strength, form, te && "Therapeutic equivalence " + te]
        .filter(Boolean)
        .join(" · "),
      {
        source: "Orange Book",
        application,
        product,
        ingredient,
        form,
        brand,
        applicant,
        strength,
        te: te || undefined,
        approval,
        reference,
        standard,
        category,
        patents: patents
          .get(id)
          ?.map(([, , , number, expiration, substance, drugProduct, useCode, delist, submitted]) => ({
            number,
            expiration,
            substance,
            drugProduct,
            useCode,
            delist,
            submitted,
          })),
        exclusivity: exclusivity.get(id)?.map(([, , , code, expiration]) => ({ code, expiration })),
      },
    );
    patents.delete(id);
    exclusivity.delete(id);
  }
  if (patents.size || exclusivity.size) throw new Error("Unmatched patents or exclusivity entries");
}

// The workflow chooses the feed from the triggering schedule. A delayed
// job or a rerun must process the same sources as the original trigger.
const refresh = process.env.FDA_DRUG_REFRESH || "all";
if (!["all", "weekday", "weekly", "monthly"].includes(refresh))
  throw new Error("Unknown drug refresh " + refresh);
const weekday = refresh === "all" || refresh === "weekday";
const weekly = refresh === "all" || refresh === "weekly";
const monthly = refresh === "all" || refresh === "monthly";

await reconcileSources([
  {
    key: "drugsfda",
    prefix: "https://www.accessdata.fda.gov/scripts/cder/daf/",
    due: weekday,
    async load() {
      const release = { date: pin.export_date, digest: Bun.SHA256.hash(JSON.stringify(pin), "hex") };
      return { release, documents: applications() };
    },
  },
  {
    key: "orange",
    prefix: "https://www.accessdata.fda.gov/scripts/cder/ob/",
    due: monthly,
    async load() {
      const release = await input("orange-book.zip", "https://www.fda.gov/media/76860/download?attachment");
      return { release, documents: products(release) };
    },
  },
  {
    key: "ndc",
    prefix: "https://api.fda.gov/drug/ndc.json?",
    due: weekday,
    async load() {
      const release = await openFDA("drug/ndc");
      return { release, documents: listings(release) };
    },
  },
  {
    key: "shortages",
    prefix: "https://api.fda.gov/drug/shortages.json?",
    due: weekday,
    async load() {
      const release = await openFDA("drug/shortages");
      return { release, documents: shortages(release) };
    },
  },
  {
    key: "unii",
    prefix: "https://precision.fda.gov/uniisearch/srs/unii/",
    due: monthly,
    async load() {
      const release = await openFDA("other/unii");
      return { release, documents: substances(release) };
    },
  },
  {
    key: "crl",
    prefix: "https://api.fda.gov/transparency/crl.json?",
    due: weekly,
    async load() {
      const release = await openFDA("transparency/crl");
      return { release, documents: letters(release), mayHaveBody: () => true };
    },
  },
  { key: "labels", prefix: labelPrefix, due: weekly, load: labelSource },
]);
