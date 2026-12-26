import { doc, fields, lookup, rows, type Release, type Row } from "../_lib/snapshot";

type Listing = {
  product_id: string;
  product_ndc: string;
  brand_name?: string;
  generic_name?: string;
  product_type?: string;
  labeler_name?: string;
  dosage_form?: string;
  route?: string[];
  marketing_category?: string;
  application_number?: string;
  marketing_start_date?: string;
  marketing_end_date?: string;
  active_ingredients?: Row[];
  packaging?: Row[];
};
export async function* listings(release: Release) {
  for await (const r of rows<Listing>(release)) {
    // The same product NDC can appear on distinct SPL listings.
    const url = lookup("drug/ndc", "product_id", r.product_id);
    yield doc(
      url,
      r.product_ndc + " · " + (r.brand_name || r.generic_name || r.product_type || "Drug listing"),
      [r.labeler_name || "NDC Directory listing", r.dosage_form, r.generic_name, r.marketing_category]
        .filter(Boolean)
        .join(" · "),
      {
        ...fields(r, [
          "product_ndc",
          "product_id",
          "brand_name",
          "generic_name",
          "labeler_name",
          "product_type",
          "dosage_form",
          "route",
          "marketing_category",
          "application_number",
          "marketing_start_date",
          "marketing_end_date",
        ]),
        ingredients: r.active_ingredients?.map((i) => fields(i, ["name", "strength"])),
        packages: r.packaging?.map((p) => fields(p, ["package_ndc", "description"])),
      },
    );
  }
}

export async function* substances(release: Release) {
  const groups = new Map<string, Set<string>>();
  for await (const { unii, substance_name } of rows(release)) {
    if (!unii || !substance_name?.trim()) throw new Error("Invalid substance");
    if (!groups.has(unii)) groups.set(unii, new Set());
    groups.get(unii)!.add(substance_name.trim());
  }
  for (const [unii, group] of groups) {
    const names = [...group].sort((a, b) => a.length - b.length || a.localeCompare(b, "en"));
    yield doc(
      "https://precision.fda.gov/uniisearch/srs/unii/" + encodeURIComponent(unii),
      "UNII " + unii + " · " + names[0],
      names.length > 1
        ? "Other listed substance names include " + names.slice(1).join(", ")
        : "FDA substance identifier " + unii + " for " + names[0],
      { unii, names },
    );
  }
}

export async function* shortages(release: Release) {
  // Several announcements can refer to the same presentation and posting date.
  const groups = new Map<string, Row[]>();
  for await (const row of rows(release)) {
    const code = row.package_ndc;
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code)!.push(row);
  }
  for (const [code, items] of groups) {
    const listings = items
      .map((r) =>
        fields(r, [
          "generic_name",
          "company_name",
          "presentation",
          "status",
          "availability",
          "update_type",
          "therapeutic_category",
          "initial_posting_date",
          "update_date",
          "dosage_form",
          "reason_for_shortage",
        ]),
      )
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b), "en"));
    const values = (key: string) => [...new Set(items.map((i) => i[key]).filter(Boolean))].sort().join(", ");
    yield doc(
      lookup("drug/shortages", "package_ndc", code),
      code + " · " + (values("generic_name") || "Drug shortage report"),
      [values("company_name"), values("status"), values("availability")].filter(Boolean).join(" · "),
      { package_ndc: code, listings },
    );
  }
}

export async function* letters(release: Release) {
  for await (const r of rows<{
    application_number?: string[];
    file_name: string;
    letter_date: string;
    company_name: string;
    approval_status: string;
    approver_center?: string[];
    letter_type?: string;
    text?: string;
  }>(release)) {
    const applications = [...(r.application_number || [])].sort().join(", ");
    const url =
      lookup("transparency/crl", "file_name", r.file_name) +
      "#" +
      encodeURIComponent(r.letter_date + "-" + (applications || r.company_name));
    const company = r.company_name || "FDA correspondence";
    yield doc(
      url,
      "Complete response · " + (applications || company) + " · " + r.letter_date,
      [
        company,
        r.approval_status && "Application status " + r.approval_status,
        r.text ? "FDA review letter" : "Letter text pending release",
      ]
        .filter(Boolean)
        .join(" · "),
      fields(r, [
        "file_name",
        "application_number",
        "letter_date",
        "company_name",
        "approval_status",
        "approver_center",
        "letter_type",
      ]),
      r.text,
    );
  }
}
