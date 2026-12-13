import { loadCatalogBatch } from "./registry";

const { labels } = JSON.parse(await Bun.stdin.text());
const after = labels["source.cursor"] ?? "";
const { documents, nextCursor } = await loadCatalogBatch(after, 10_000);

// Adapt the shared V0 catalog loader's README body to the V1 STREAM format.
for (const { url, meta, body } of documents) {
  await Bun.stdout.write(JSON.stringify({
    url,
    meta,
    ...(body && {
      body: { filetype: "md", data_type: "text/markdown", data: body.data },
    }),
  }) + "\n");
}

await Bun.stdout.write(JSON.stringify({ op: "label", labels: { "source.cursor": nextCursor } }) + "\n");
console.error(JSON.stringify({ after, visited: documents.map(({ meta }) => meta.corpus), nextCursor }));
