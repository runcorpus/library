import { doc, openFDA, reconcile, rows } from "../../scripts/fda/snapshot";

const release = await openFDA("other/unii");
async function* substances() {
  const groups = new Map<string, Set<string>>();
  for await (const { unii, substance_name } of rows(release)) {
    if (!unii || !substance_name?.trim()) throw new Error("Invalid substance");
    if (!groups.has(unii)) groups.set(unii, new Set());
    groups.get(unii)!.add(substance_name.trim());
  }
  for (const [unii, group] of groups) {
    const names = [...group].sort((a, b) => a.length - b.length || a.localeCompare(b, "en"));
    yield doc(
      "https://precision.fda.gov/uniisearch/srs/unii/" + encodeURIComponent(unii),
      "UNII " + unii + " · " + names[0],
      names.length > 1
        ? "Other listed substance names include " + names.slice(1).join(", ")
        : "FDA substance identifier " + unii + " for " + names[0],
      { unii, names },
    );
  }
}
await reconcile(release, substances());
