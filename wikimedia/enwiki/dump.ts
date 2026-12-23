import { parseXml } from "./articles";
import { inflate } from "./inflate";
import type { Archive } from "./source";

type Prepare = (archive: Archive, signal: AbortSignal) => Promise<string>;

export async function* importDump(
  archives: Archive[], identity: Record<string, string>, start: number, prepare: Prepare,
) {
  const controller = new AbortController();
  const { signal } = controller;
  const progress = (cursor: number) => {
    const complete = cursor === archives.length;
    return {
      op: "label" as const,
      labels: {
        ...identity,
        "source.cursor": String(cursor),
        "source.complete": String(complete),
        ...(complete && { "source.updated_through": identity["source.snapshot"] + "T00:00:00Z" }),
      },
    };
  };

  // Reserve at most three simultaneous requests for the current file and
  // five successors. Only checksum-verified files reach the decompressor.
  const lanes: Promise<unknown>[] = [Promise.resolve(), Promise.resolve(), Promise.resolve()];
  function schedule(i: number) {
    const lane = i % lanes.length;
    const ready = lanes[lane].then(() => {
      signal.throwIfAborted();
      return prepare(archives[i], signal);
    }).then(path => ({ path }), error => ({ error }));
    lanes[lane] = ready;
    return ready;
  }
  const downloads = new Map<number, ReturnType<typeof schedule>>();
  async function stage(i: number) {
    try {
      const ready = await downloads.get(i)!;
      if ("error" in ready) throw ready.error;
      return await inflate(ready.path, signal);
    } catch (error) {
      return { error };
    }
  }
  const xml = new Map<number, ReturnType<typeof stage>>();
  try {
    if (!start) yield progress(0);
    for (let i = start; i < archives.length; i++) {
      for (let j = i; j <= i + 5 && j < archives.length; j++) {
        if (!downloads.has(j)) downloads.set(j, schedule(j));
      }
      for (let j = i; j <= i + 2 && j < archives.length; j++) {
        if (!xml.has(j)) xml.set(j, stage(j));
      }
      const current = await xml.get(i)!;
      if ("error" in current) throw current.error;
      console.error(`Parsing archive ${i + 1}/${archives.length} · ${archives[i].name}`);
      let count = 0;
      for await (const document of parseXml(current.input, archives[i])) {
        yield document;
        // Let the first batch through without advancing the archive cursor.
        if (++count === 1 && i === start) yield progress(i);
      }
      xml.delete(i);
      await current.close();
      downloads.delete(i);
      console.error(`${archives[i].name}: ${count} articles`);
      yield progress(i + 1);
      if (i + 1 < archives.length) yield { op: "flush" as const };
    }
  } finally {
    controller.abort();
    await Promise.all([...xml.values()].map(async pending => {
      const result = await pending;
      if (!("error" in result)) await result.close();
    }));
    await Promise.all(lanes);
  }
}
