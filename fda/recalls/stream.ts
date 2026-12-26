import { doc, fields, lookup, openFDA, reconcileSources, rows, type Release } from "../_lib/snapshot";

async function* enforcement(release: Release, category: "drug" | "food") {
  const endpoint = category + "/enforcement";
  for await (const r of rows(release)) {
    const number = r.recall_number?.trim();
    const url = number
      ? lookup(endpoint, "recall_number", number)
      : lookup(endpoint, "event_id", r.event_id) + "#unclassified";
    const product = r.product_description || r.recalling_firm || (category === "drug" ? "Drug product" : "Food product");
    const reason = r.reason_for_recall || "Reported by " + r.recalling_firm;
    yield doc(
      url,
      (number || "Recall event " + r.event_id) + " · " + product,
      (r.classification || "Recall") + " — " + reason,
      {
        category,
        ...fields(r, [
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
      },
    );
  }
}

async function* devices(release: Release) {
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
      {
        category: "device",
        ...fields(r, [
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
      },
      longList ? r.code_info : undefined,
    );
  }
}

const drug = await openFDA("drug/enforcement");
const food = await openFDA("food/enforcement");
const device = await openFDA("device/recall");
await reconcileSources([
  { key: "drug", prefix: "https://api.fda.gov/drug/enforcement.json?", release: drug, documents: enforcement(drug, "drug") },
  { key: "food", prefix: "https://api.fda.gov/food/enforcement.json?", release: food, documents: enforcement(food, "food") },
  {
    key: "device",
    prefix: "https://api.fda.gov/device/recall.json?",
    release: device,
    documents: devices(device),
    // Both a long list and a missing list omit code_info from metadata.
    mayHaveBody: item => !("code_info" in item.meta),
  },
]);
