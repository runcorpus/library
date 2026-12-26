import { doc, fields, lookup, openFDA, reconcile, rows } from "../../scripts/fda/snapshot";

const release = await openFDA("device/recall");
async function* recalls() {
  for await (const r of rows(release)) {
    // A single cfres_id can cover more than one recall number.
    const url = lookup("device/recall", "product_res_number", r.product_res_number);
    // Some lists contain millions of serial numbers. Leave room for the rest
    // of the 1 MiB metadata record and preserve long lists as searchable text.
    const longList = Buffer.byteLength(r.code_info || "") > 128 * 1024;
    yield doc(
      url,
      r.product_res_number + " · " + (r.product_description || r.recalling_firm || "Device recall"),
      [
        r.recall_status || "FDA device recall",
        r.reason_for_recall || r.root_cause_description,
        r.event_date_posted,
      ]
        .filter(Boolean)
        .join(" · "),
      fields(r, [
        "product_res_number",
        "res_event_number",
        "cfres_id",
        "recall_status",
        "product_code",
        "product_description",
        "recalling_firm",
        "reason_for_recall",
        "root_cause_description",
        "event_date_initiated",
        "event_date_posted",
        "event_date_terminated",
        "distribution_pattern",
        "product_quantity",
        ...(longList ? [] : ["code_info"]),
        "k_numbers",
        "pma_numbers",
      ]),
      longList ? r.code_info : undefined,
    );
  }
}
await reconcile(release, recalls());
