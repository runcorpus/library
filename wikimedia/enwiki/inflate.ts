import { randomUUID } from "node:crypto";
import { open, unlink, type FileHandle } from "node:fs/promises";

const maxXmlBytes = 24 * 1024 ** 3;

// Use one private file per archive. Readers can start before bzip2 finishes.
// The open descriptor owns the scratch space even if the producer is killed.
async function scratch(path: string) {
  const name = path + "." + randomUUID() + ".xml";
  const file = await open(name, "wx+", 0o600);
  try {
    await unlink(name);
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

export async function inflate(path: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const file = await scratch(path);
  try {
    signal.throwIfAborted();
    const child = Bun.spawn(["bzip2", "-dc", path], { stdout: "pipe", stderr: "inherit" });
    const stop = () => { if (child.exitCode === null) child.kill(); };
    signal.addEventListener("abort", stop, { once: true });

    async function* decompress() {
      try {
        yield* child.stdout;
        if (await child.exited !== 0) throw new Error("Decompression failed for " + path);
      } finally {
        stop();
        await child.exited;
        signal.removeEventListener("abort", stop);
      }
    }

    const { input, finished } = spool(file, decompress());
    return {
      input,
      async close() {
        stop();
        await finished;
        await file.close();
      },
    };
  } catch (error) {
    await file.close();
    throw error;
  }
}

export function spool(file: FileHandle, source: AsyncIterable<Uint8Array>) {
  let published = 0;
  let done = false;
  let wake: (() => void) | undefined;

  async function write() {
    const hash = new Bun.CryptoHasher("sha256");
    for await (const chunk of source) {
      if (published + chunk.length > maxXmlBytes) throw new Error("Decompressed XML exceeds 24 GiB");
      let offset = 0;
      while (offset < chunk.length) {
        const { bytesWritten } = await file.write(chunk, offset, chunk.length - offset, published + offset);
        if (!bytesWritten) throw new Error("Short XML write");
        offset += bytesWritten;
      }
      hash.update(chunk);
      published += chunk.length;
      wake?.();
    }
    return hash.digest("hex");
  }

  // A later archive may fail while an earlier one is still being indexed.
  // Return that error to its own reader, before the corresponding checkpoint.
  const finished = write().then(digest => ({ digest }), error => ({ error })).finally(() => {
    done = true;
    wake?.();
  });

  async function* read() {
    const hash = new Bun.CryptoHasher("sha256");
    const buffer = Buffer.allocUnsafe(256 * 1024);
    let offset = 0;
    while (offset < published || !done) {
      if (offset === published) {
        await new Promise<void>(resolve => { wake = resolve; });
        wake = undefined;
        continue;
      }
      const count = Math.min(buffer.length, published - offset);
      const { bytesRead } = await file.read(buffer, 0, count, offset);
      if (!bytesRead) throw new Error("Short XML read");
      const bytes = buffer.subarray(0, bytesRead);
      hash.update(bytes);
      offset += bytesRead;
      yield bytes;
    }
    const result = await finished;
    if ("error" in result) throw result.error;
    if (hash.digest("hex") !== result.digest) throw new Error("XML checksum mismatch");
  }
  return { input: read(), finished };
}
