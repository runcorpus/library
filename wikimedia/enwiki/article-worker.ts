import { parentPort } from "node:worker_threads";
import { article } from "./articles";
import type { Batch } from "./parallel";

const port = parentPort!;
port.on("message", (batch: Batch) => {
  const documents = [];
  for (const { title, text } of batch) {
    const doc = article(title, text);
    if (doc) documents.push(doc);
  }
  port.postMessage(documents);
});
