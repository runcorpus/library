import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { directory } from "../shared";
import { probe } from "./bulk";
import { prepareIndexes } from "./indexes";

// Compare the complete source set. A filing can be corrected in any quarter
// without a corresponding change in the nightly Submissions ZIP.
export async function plan(collection: string) {
  if (!["sec/companyfacts", "sec/edgar", "sec/filings"].includes(collection))
    throw Error("Unexpected SEC collection: " + collection);
  const submissions = await probe("submissions");
  const companyfacts = collection === "sec/companyfacts" ? await probe("companyfacts") : "";
  const hash = new Bun.CryptoHasher("sha256");
  hash.update(JSON.stringify([collection, submissions, companyfacts]));
  if (collection !== "sec/companyfacts") {
    for (const name of await prepareIndexes()) {
      const file = join(directory, "indexes", name);
      hash.update(name);
      hash.update(Bun.SHA256.hash(Bun.mmap(file)));
    }
  }
  const reliable = submissions && (collection !== "sec/companyfacts" || companyfacts);
  const sources = reliable ? hash.digest("hex") : "";
  const receipt = Bun.file(join(directory, "state", "sources"));
  let previous = "";
  if (sources && await receipt.exists()) {
    const [digest, saved] = (await receipt.text()).trim().split(" ");
    if (sources === saved && /^[a-f0-9]{64}$/.test(digest)) previous = digest;
  }
  return { submissions, companyfacts, sources, previous };
}

if (import.meta.main) {
  const versions = await plan(process.argv[2]);
  if (!versions.sources) console.warn("Incomplete SEC validators. Checking the archives directly.");
  for (const [key, value] of Object.entries(versions)) {
    await appendFile(process.env.GITHUB_OUTPUT!, key + "=" + value + "\n");
  }
}
