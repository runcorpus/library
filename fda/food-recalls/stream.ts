import { doc, fields, lookup, openFDA, reconcile, rows } from "../../scripts/fda/snapshot";

const endpoint = "food/enforcement";
const release = await openFDA(endpoint);
async function* recalls() {
  for await (const r of rows(release)) {
    const number = r.recall_number?.trim();
    const url = number
      ? lookup(endpoint, "recall_number", number)
      : lookup(endpoint, "event_id", r.event_id) + "#unclassified";
    const product = r.product_description || r.recalling_firm || "Food product";
    const reason = r.reason_for_recall || "Reported by " + r.recalling_firm;
    yield doc(
      url,
      (number || "Recall event " + r.event_id) + " · " + product,
      (r.classification || "Recall") + " — " + reason,
      fields(r, [
        "event_id",
        "recall_number",
        "recalling_firm",
        "product_description",
        "reason_for_recall",
        "classification",
        "status",
        "recall_initiation_date",
        "report_date",
        "termination_date",
        "distribution_pattern",
        "product_quantity",
        "code_info",
        "more_code_info",
        "voluntary_mandated",
      ]),
    );
  }
}
await reconcile(release, recalls());
