import { doc, fda, fields, openFDA, reconcile, rows } from "../../scripts/fda/snapshot";

const release = await openFDA("device/pma");
async function* applications() {
  for await (const r of rows(release)) {
    if (!r.pma_number || !r.applicant) throw new Error("Incomplete PMA");
    const id = r.pma_number + (r.supplement_number || "");
    yield doc(
      fda + "cfpma/pma.cfm?id=" + encodeURIComponent(id),
      id + " · " + (r.trade_name || r.generic_name || "Premarket approval application"),
      [r.applicant, r.supplement_reason || r.generic_name, r.decision_code, r.decision_date]
        .filter(Boolean)
        .join(" · "),
      fields(r, [
        "pma_number",
        "supplement_number",
        "supplement_type",
        "supplement_reason",
        "product_code",
        "trade_name",
        "generic_name",
        "applicant",
        "advisory_committee_description",
        "date_received",
        "decision_date",
        "decision_code",
        "ao_statement",
      ]),
    );
  }
}
await reconcile(release, applications());
