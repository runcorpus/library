import { doc, fda, fields, openFDA, reconcileSources, rows, type Release } from "../_lib/snapshot";

async function* submissions(release: Release) {
  for await (const r of rows(release)) {
    if (!r.k_number || !r.device_name || !r.applicant) throw new Error("Incomplete 510(k)");
    yield doc(
      fda + "cfpmn/pmn.cfm?ID=" + encodeURIComponent(r.k_number),
      r.k_number + " · " + r.device_name,
      [r.applicant, r.clearance_type, r.decision_description || r.decision_code, r.decision_date]
        .filter(Boolean)
        .join(" · "),
      {
        source: "510(k)",
        ...fields(r, [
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
      },
    );
  }
}

async function* applications(release: Release) {
  for await (const r of rows(release)) {
    if (!r.pma_number || !r.applicant) throw new Error("Incomplete PMA");
    const id = r.pma_number + (r.supplement_number || "");
    yield doc(
      fda + "cfpma/pma.cfm?id=" + encodeURIComponent(id),
      id + " · " + (r.trade_name || r.generic_name || "Premarket approval application"),
      [r.applicant, r.supplement_reason || r.generic_name, r.decision_code, r.decision_date]
        .filter(Boolean)
        .join(" · "),
      {
        source: "PMA",
        ...fields(r, [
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
      },
    );
  }
}

async function* classifications(release: Release) {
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

export async function catalog(
  state: { base: string; labels: Record<string, string>; prefix: string },
  refresh: string,
) {
  const decisions = refresh === "all" || refresh === "decisions";
  await reconcileSources([
    {
      key: "510k",
      prefix: fda + "cfpmn/",
      due: decisions,
      async load() {
        const release = await openFDA("device/510k");
        return { release, documents: submissions(release) };
      },
    },
    {
      key: "pma",
      prefix: fda + "cfpma/",
      due: decisions,
      async load() {
        const release = await openFDA("device/pma");
        return { release, documents: applications(release) };
      },
    },
    {
      key: "classification",
      prefix: fda + "cfPCD/",
      due: refresh === "all" || refresh === "classifications",
      async load() {
        const release = await openFDA("device/classification");
        return { release, documents: classifications(release) };
      },
    },
  ], { ...state, seed: refresh === "inventory" });
}
