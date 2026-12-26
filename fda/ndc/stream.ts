import { doc, fields, lookup, openFDA, reconcile, rows, type Row } from "../../scripts/fda/snapshot";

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
const release = await openFDA("drug/ndc");
async function* listings() {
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
await reconcile(release, listings());
