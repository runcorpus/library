import { Worker } from "node:worker_threads";
import type { article } from "./articles";

export type Batch = { title: string; text: string }[];
type Documents = NonNullable<ReturnType<typeof article>>[];
type Result = { docs: Documents } | { error: Error };

export async function* convert(batches: AsyncIterable<Batch>, concurrency: number) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) throw new Error("Invalid worker count");
  const pool: Worker[] = [];
  const idle: Worker[] = [];
  const pending: Promise<Result>[] = [];
  let available: (() => void) | undefined;
  let failed: Error | undefined;
  let closing = false;

  function startWorker() {
    const worker = new Worker(new URL("./article-worker.ts", import.meta.url));
    pool.push(worker);
    const fail = (error: Error) => {
      if (closing) return;
      failed ??= error;
      current.get(worker)?.({ error });
      available?.();
    };
    worker.on("error", fail);
    worker.on("messageerror", fail);
    worker.on("exit", code => fail(new Error("Article worker exited early: " + code)));
    worker.on("message", (docs: Documents) => {
      current.get(worker)!({ docs });
      current.delete(worker);
      idle.push(worker);
      available?.();
    });
    return worker;
  }

  const current = new Map<Worker, (result: Result) => void>();
  async function* emitNext() {
    const result = await pending.shift()!;
    if ("error" in result) throw result.error;
    yield* result.docs;
  }

  try {
    for await (const batch of batches) {
      // Bound completed batches too, even when the first batch is slow.
      if (pending.length >= 2 * concurrency) yield* emitNext();
      if (!idle.length && pool.length === concurrency && !failed) {
        await new Promise<void>(resolve => { available = resolve; });
        available = undefined;
      }
      if (failed) throw failed;
      const worker = idle.pop() ?? startWorker();
      pending.push(new Promise<Result>(resolve => current.set(worker, resolve)));
      worker.postMessage(batch);
    }
    while (pending.length) yield* emitNext();
    if (failed) throw failed;
  } finally {
    closing = true;
    await Promise.all(pool.map(worker => worker.terminate()));
  }
}
