import { once } from "node:events";
import { catchUp } from "./changes";
import { importDump } from "./dump";
import { completedBaseline, openExport, resumeIndex } from "./source";

async function emit(record: unknown) {
  if (!process.stdout.write(JSON.stringify(record) + "\n")) await once(process.stdout, "drain");
}

const { sha256, labels } = JSON.parse(await Bun.stdin.text());
if (!/^[a-f0-9]{64}$/.test(sha256) || !labels) throw new Error("Invalid STREAM context");
const saved = sha256 === "0".repeat(64) ? undefined : labels;
const date = (process.env.WIKI_SNAPSHOT ?? saved?.["source.snapshot"] ?? "")
  .replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");

if (saved?.["source.complete"] === "true") {
  // The sealed tag carries everything needed on a machine without the dump.
  const baseline = completedBaseline(saved, date);
  for await (const op of catchUp(baseline, saved["source.updated_through"] ?? baseline)) {
    await emit(op);
  }
} else {
  if (saved?.["source.updated_through"]) throw new Error("Incomplete dump has a change cursor");
  const { archives, identity, prepare } = await openExport(date, saved);
  const start = saved ? resumeIndex(saved, identity, archives.length) : 0;
  for await (const op of importDump(archives, identity, start, prepare)) await emit(op);
}
