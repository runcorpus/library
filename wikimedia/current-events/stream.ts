import { loadArchive, reconcile, refreshArchive, stagingList } from "./archive";
import { confirmRemovals, toDocument } from "./wikipedia";

const { sha256, labels } = JSON.parse(await Bun.stdin.text());
const previous = labels["source.archive"];
const pending = labels["source.pending"];
const cursor = labels["source.cursor"] ?? "";
if (!previous && !pending && sha256 !== "0".repeat(64)) {
  throw new Error("Missing archive inventory for this snapshot. Restore the matching checkpoint.");
}
if (cursor && !pending) throw new Error("Missing pending inventory for the saved date cursor");
const base = previous ? await loadArchive(previous) : { id: "", days: [] };
// A local resume finishes the exact revision set it started, even if an old
// Wikipedia page was edited again while the build was stopped.
const pinned = pending || process.env.WIKIMEDIA_ARCHIVE;
const target = pinned ? await loadArchive(pinned) : await refreshArchive();
if (!pending) await confirmRemovals(base.days, target.days);
const { deleted, documents } = await reconcile(base.days, target.days);
await stagingList(base, target);
const emit = (record: unknown) => Bun.stdout.write(JSON.stringify(record) + "\n");
if (!pending) {
  await emit({ op: "label", labels: { "source.pending": target.id, "source.cursor": "" } });
}
if (!cursor) {
  for (const url of deleted) await emit({ op: "delete", url });
}
let sent = 0;
let checkpoint = 0;
for (const [index, item] of documents.entries()) {
  if (item.date <= cursor) continue;
  await emit(toDocument(item));
  sent++;
  if (sent - checkpoint >= 1000 && documents[index + 1]?.date !== item.date) {
    await emit({ op: "label", labels: { "source.cursor": item.date } });
    await emit({ op: "flush" });
    checkpoint = sent;
  }
}
await emit({ op: "label", labels: {
  "source.archive": target.id,
  "source.pending": "",
  "source.cursor": "",
} });
console.error(JSON.stringify({ days: target.days.length, sent, deleted: cursor ? 0 : deleted.length }));
