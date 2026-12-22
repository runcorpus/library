import { once } from "node:events";
import { articles } from "./articles";
import { catchUp } from "./changes";
import { completedBaseline, openExport, resumeIndex } from "./source";

async function emit(record: unknown) {
  if (!process.stdout.write(JSON.stringify(record) + "\n")) await once(process.stdout, "drain");
}

const { sha256, labels } = JSON.parse(await Bun.stdin.text());
const fresh = sha256 === "0".repeat(64);
const date = process.env.WIKI_SNAPSHOT ?? labels["source.snapshot"] ?? "";

if (!fresh && labels["source.complete"] === "true") {
  // The sealed tag carries everything needed on a machine without the dump.
  const baseline = completedBaseline(labels, date);
  for await (const op of catchUp(baseline, labels["source.updated_through"] ?? baseline)) {
    await emit(op);
  }
} else {
  if (labels["source.updated_through"]) throw new Error("Incomplete dump has a change cursor");
  await importDump();
}

async function importDump() {
  const controller = new AbortController();
  const { archives, identity, prepare } = await openExport(
    date, controller.signal, fresh ? undefined : labels["source.manifest"],
  );
  const start = fresh ? 0 : resumeIndex(labels, identity, archives.length);
  function progress(cursor: number) {
    const complete = cursor === archives.length;
    return emit({
      op: "label",
      labels: {
        ...identity,
        "source.cursor": String(cursor),
        "source.complete": String(complete),
        ...(complete && { "source.updated_through": `${date}T00:00:00Z` }),
      },
    });
  }

  if (!start) await progress(0);
  // Prepare at most one archive ahead. A download error must not discard the
  // checkpoint for the archive currently being indexed.
  const load = (i: number) => prepare(archives[i]).then(path => ({ path }), error => ({ error }));
  let pending = load(start);
  let first = true;
  try {
    for (let i = start; i < archives.length; i++) {
      const current = await pending;
      if ("error" in current) throw current.error;
      if (i + 1 < archives.length) pending = load(i + 1);
      let count = 0;
      for await (const document of articles(current.path, archives[i])) {
        await emit(document);
        count++;
        if (first) {
          await progress(i); // Send the first document without advancing the checkpoint.
          first = false;
        }
      }
      console.error(`${archives[i].name}: ${count} articles`);
      await progress(i + 1);
      if (i + 1 < archives.length) await emit({ op: "flush" });
    }
  } finally {
    controller.abort();
    await pending;
  }
}
