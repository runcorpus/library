import { doc, fda, fields, openFDA, reconcile, rows } from "../../scripts/fda/snapshot";

const release = await openFDA("device/classification");
async function* classifications() {
  for await (const r of rows(release)) {
    if (!r.product_code || !r.device_name) throw new Error("Missing product classification");
    const specialty = r.medical_specialty_description === "Unknown" ? "" : r.medical_specialty_description;
    yield doc(
      fda + "cfPCD/classification.cfm?ID=" + encodeURIComponent(r.product_code),
      r.product_code + " · " + r.device_name,
      [
        r.device_class ? "FDA device class " + r.device_class : "FDA device classification",
        specialty,
        r.regulation_number && "21 CFR " + r.regulation_number,
        r.definition,
      ]
        .filter(Boolean)
        .join(" · "),
      fields(r, [
        "product_code",
        "device_name",
        "device_class",
        "regulation_number",
        "medical_specialty_description",
        "definition",
        "review_panel",
        "gmp_exempt_flag",
        "implant_flag",
        "life_sustain_support_flag",
        "summary_malfunction_reporting",
      ]),
    );
  }
}
await reconcile(release, classifications());
