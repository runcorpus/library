import { doc, fields, lookup, openFDA, reconcile, rows } from "../../scripts/fda/snapshot";

const release = await openFDA("transparency/crl");
async function* letters() {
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
await reconcile(release, letters());
