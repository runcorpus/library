import { doc, input, reconcile } from "../../scripts/fda/snapshot";

const release = await input("orange-book.zip", "https://www.fda.gov/media/76860/download?attachment");
const files = await new Bun.Archive(await Bun.file(release.path).bytes()).files();
async function table(name: string, header: string) {
  const file = files.get(name + ".txt");
  if (!file) throw new Error("Missing " + name);
  const lines = (await file.text()).trimEnd().split(/\r?\n/);
  if (lines.shift() !== header || !lines.length) throw new Error("Unexpected Orange Book table " + name);
  const width = header.split("~").length;
  return lines.map((line) => {
    const cols = line.split("~");
    if (cols.length !== width) throw new Error("Malformed " + name + " row");
    return cols;
  });
}

const key = (row: string[]) => row.slice(0, 3).join("-");
const patents = Map.groupBy(
  await table(
    "patent",
    "Appl_Type~Appl_No~Product_No~Patent_No~Patent_Expire_Date_Text~Drug_Substance_Flag~Drug_Product_Flag~Patent_Use_Code~Delist_Flag~Submission_Date",
  ),
  key,
);
const exclusivity = Map.groupBy(
  await table("exclusivity", "Appl_Type~Appl_No~Product_No~Exclusivity_Code~Exclusivity_Date"),
  key,
);
async function* products() {
  const data = await table(
    "products",
    "Ingredient~DF;Route~Trade_Name~Applicant~Strength~Appl_Type~Appl_No~Product_No~TE_Code~Approval_Date~RLD~RS~Type~Applicant_Full_Name",
  );
  for (const row of data) {
    const [
      ingredient,
      form,
      brand,
      shortName,
      strength,
      type,
      number,
      product,
      te,
      approval,
      reference,
      standard,
      category,
      fullName,
    ] = row;
    const id = key(row.slice(5));
    if (!/^[AN]-\d{6}-\d{3}$/.test(id)) throw new Error("Invalid product " + id);
    const application = (type === "A" ? "ANDA" : "NDA") + number;
    const applicant = fullName || shortName;
    const url =
      "https://www.accessdata.fda.gov/scripts/cder/ob/results_product.cfm?Appl_Type=" +
      type +
      "&Appl_No=" +
      number +
      "#product-" +
      product;
    yield doc(
      url,
      application + " product " + product + " · " + (brand || ingredient),
      [applicant, ingredient, strength, form, te && "Therapeutic equivalence " + te]
        .filter(Boolean)
        .join(" · "),
      {
        application,
        product,
        ingredient,
        form,
        brand,
        applicant,
        strength,
        te: te || undefined,
        approval,
        reference,
        standard,
        category,
        patents: patents
          .get(id)
          ?.map(([, , , number, expiration, substance, drugProduct, useCode, delist, submitted]) => ({
            number,
            expiration,
            substance,
            drugProduct,
            useCode,
            delist,
            submitted,
          })),
        exclusivity: exclusivity.get(id)?.map(([, , , code, expiration]) => ({ code, expiration })),
      },
    );
    patents.delete(id);
    exclusivity.delete(id);
  }
  if (patents.size || exclusivity.size) throw new Error("Unmatched patents or exclusivity entries");
}
await reconcile(release, products());
