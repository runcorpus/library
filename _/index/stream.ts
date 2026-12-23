import { helloWorldUrl, loadCatalogBatch } from "./registry";

const { sha256, labels } = JSON.parse(await Bun.stdin.text());
const after = labels["source.cursor"] ?? "";
const { documents, nextCursor, counts } = await loadCatalogBatch(after, 10_000);

// Older snapshots already contain this entry. Skipping it only prevents new inserts.
if (sha256 !== "0".repeat(64)) {
  await Bun.stdout.write(JSON.stringify({ op: "delete", url: helloWorldUrl }) + "\n");
}

for (const document of documents) {
  await Bun.stdout.write(JSON.stringify(document) + "\n");
}

await Bun.stdout.write(JSON.stringify({ op: "label", labels: { "source.cursor": nextCursor } }) + "\n");
console.error(JSON.stringify({ metadata: counts, after, visited: documents.map(({ meta }) => meta.corpus), nextCursor }));
