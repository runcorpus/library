import { doc, fda, fields, openFDA, reconcile, rows } from "../../scripts/fda/snapshot";

const release = await openFDA("device/510k");
async function* submissions() {
  for await (const r of rows(release)) {
    if (!r.k_number || !r.device_name || !r.applicant) throw new Error("Incomplete 510(k)");
    yield doc(
      fda + "cfpmn/pmn.cfm?ID=" + encodeURIComponent(r.k_number),
      r.k_number + " · " + r.device_name,
      [r.applicant, r.clearance_type, r.decision_description || r.decision_code, r.decision_date]
        .filter(Boolean)
        .join(" · "),
      fields(r, [
        "k_number",
        "applicant",
        "device_name",
        "product_code",
        "advisory_committee_description",
        "date_received",
        "decision_date",
        "decision_code",
        "decision_description",
        "clearance_type",
        "third_party_flag",
      ]),
    );
  }
}
await reconcile(release, submissions());
