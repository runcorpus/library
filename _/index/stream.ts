import { loadCatalogBatch } from "./registry";

const { labels } = JSON.parse(await Bun.stdin.text());
const after = labels["source.cursor"] ?? "";
const { documents, nextCursor, counts } = await loadCatalogBatch(after, 10_000);

for (const document of documents) {
  await Bun.stdout.write(JSON.stringify(document) + "\n");
}

await Bun.stdout.write(JSON.stringify({ op: "label", labels: { "source.cursor": nextCursor } }) + "\n");
console.error(JSON.stringify({ metadata: counts, after, visited: documents.map(({ meta }) => meta.corpus), nextCursor }));
