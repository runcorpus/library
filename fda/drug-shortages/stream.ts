import { doc, fields, lookup, openFDA, reconcile, rows, type Row } from "../../scripts/fda/snapshot";

const release = await openFDA("drug/shortages");
async function* shortages() {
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
await reconcile(release, shortages());
