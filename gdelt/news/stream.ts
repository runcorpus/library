import { fetchLatestGkgTimestamp, toDocument } from "./gdelt";
import { prepareWindow, pruneBefore } from "./slices";

const { sha256, labels } = JSON.parse(await Bun.stdin.text());
const previous = labels["source.cursor"];
const pending = labels["source.pending"];
if (!previous && !pending && sha256 !== "0".repeat(64)) throw new Error("Missing GDELT cursor");
const end = pending || process.env.GDELT_END || await fetchLatestGkgTimestamp();
const emit = (record: unknown) => Bun.stdout.write(JSON.stringify(record) + "\n");

if (end === previous) {
  console.error(JSON.stringify({ previous, end, downloaded: 0, deleted: 0, emitted: 0 }));
} else {
  const { downloaded, deleted, items, previousDigest, digest } = await prepareWindow(end, previous);
  if (previous && labels["source.sha256"] !== previousDigest) throw new Error("Previous GKG window changed");
  if (pending && labels["source.pending_sha256"] !== digest) throw new Error("Pending GKG window changed");
  if (previous && !pending) await pruneBefore(previous);
  // Pin the incoming window for retries before any automatic checkpoint.
  await emit({ op: "label", labels: { "source.pending": end, "source.pending_sha256": digest } });
  for (const url of deleted) await emit({ op: "delete", url });
  for (const item of items) await emit(toDocument(item));
  await emit({ op: "label", labels: {
    "source.cursor": end, "source.sha256": digest, "source.pending": "", "source.pending_sha256": "",
  } });
  console.error(JSON.stringify({ previous, end, downloaded, deleted: deleted.length, emitted: items.length }));
}
