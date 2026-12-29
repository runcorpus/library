import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { directory, download } from "../shared";

export async function prepareIndexes() {
  const indexes = join(directory, "indexes");
  await mkdir(indexes, { recursive: true });
  const today = new Date();
  const last = today.getUTCFullYear() * 4 + Math.floor(today.getUTCMonth() / 3);
  const files: string[] = [];
  for (let q = 1994 * 4; q <= last; q++) files.push(Math.floor(q / 4) + "-QTR" + (q % 4 + 1) + ".gz");
  let next = 0, slot = 0;
  async function worker() {
    while (next < files.length) {
      const name = files[next++];
      slot = Math.max(Date.now(), slot + 250);
      await Bun.sleep(slot - Date.now());
      await download("full-index/" + name.slice(0, -3).replace("-", "/") + "/master.gz", join(indexes, name), true);
    }
  }
  await Promise.all(Array.from({ length: 3 }, worker));
  await Bun.write(join(directory, "quarters.json"), JSON.stringify(files));
  return files;
}
