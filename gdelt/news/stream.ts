import { fetchLatestGkgTimestamp, metadataCounts, toDocument } from "./gdelt";
import { prepareWindow, pruneBefore } from "./slices";

const { sha256, labels } = JSON.parse(await Bun.stdin.text());
const previous = labels["source.cursor"];
const pending = labels["source.pending"];
if (!previous && !pending && sha256 !== "0".repeat(64)) throw new Error("Missing GDELT cursor");
const end = pending || process.env.GDELT_END || await fetchLatestGkgTimestamp();
const emit = (record: unknown) => Bun.stdout.write(JSON.stringify(record) + "\n");

const metadata = metadataCounts();
const legacyBase = labels["source.parser"] !== "2";
if (end === previous && !legacyBase && !pending) {
  console.error(JSON.stringify({ metadata, previous, end, downloaded: 0, deleted: 0, emitted: 0 }));
} else {
  const { downloaded, deleted, items, previousDigest, pendingDigest, digest } = await prepareWindow(end, previous, {
    legacyBase, legacyPending: Boolean(pending && !labels["source.parser"]),
  });
  if (previous && labels["source.sha256"] !== previousDigest) throw new Error("Previous GKG window changed");
  if (pending && labels["source.pending_sha256"] !== pendingDigest) throw new Error("Pending GKG window changed");
  if (previous && !pending) await pruneBefore(previous);
  // Pin the incoming window for retries before any automatic checkpoint.
  await emit({ op: "label", labels: {
    "source.parser": legacyBase && previous ? "migrating" : "2",
    "source.pending": end, "source.pending_sha256": digest,
  } });
  for (const url of deleted) await emit({ op: "delete", url });
  for (const item of items) await emit(toDocument(item, metadata));
  await emit({ op: "label", labels: {
    "source.parser": "2", "source.cursor": end, "source.sha256": digest,
    "source.pending": "", "source.pending_sha256": "",
  } });
  console.error(JSON.stringify({ metadata, previous, end, downloaded, deleted: deleted.length, emitted: items.length }));
}
