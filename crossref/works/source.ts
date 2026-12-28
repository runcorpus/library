import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

export const inventory = "576abfcf11f7620e19dff50b9ba8e342f5ece63c310a68986787925097977f7c";
export const fileCount = 35908;
const url = "https://academictorrents.com/download/b5ee0e102689b3e67023dd024694c0f5f124646f.torrent";

async function manifest() {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw Error(`Torrent HTTP ${response.status}`);
      const bytes = await response.bytes();
      if (Bun.SHA256.hash(bytes, "hex") !== inventory) throw Error("Crossref manifest digest mismatch");
      return bytes;
    } catch (error) {
      if (attempt >= 4) throw error;
      await Bun.sleep(1000 * 2 ** attempt);
    }
  }
}

// Keep the torrent client alive across files. A restart requests only the
// remaining range, including any shared piece at its left boundary.
export async function* files(start: number, end = fileCount) {
  const bytes = await manifest();
  const scratch = resolve(import.meta.dir, "../../.scratch");
  await mkdir(scratch, { recursive: true });
  let failures = 0;
  while (start < end) {
    const dir = await mkdtemp(join(scratch, "crossref-"));
    try {
      const path = join(dir, "release.torrent");
      await Bun.write(path, bytes);
      const child = Bun.spawn(["python3", resolve(import.meta.dir, "pieces.py"), path, String(start), String(end)],
        { cwd: dir, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
      try {
        let name = "";
        for await (const chunk of child.stdout) {
          name += Buffer.from(chunk).toString();
          if (!name.endsWith("\n")) continue;
          yield join(dir, name.trimEnd());
          name = "";
          start++;
          failures = 0;
          child.stdin.write("next\n");
          await child.stdin.flush();
        }
        if (await child.exited === 0 && start === end) return;
        if (++failures >= 4 || start === end) throw Error(`Torrent stopped at file ${start}`);
      } finally {
        if (child.exitCode === null) child.kill();
        await child.exited;
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    await Bun.sleep(1000 * 2 ** failures);
  }
}
