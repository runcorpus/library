import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { releases, type Release } from "./source";
import { stream } from "./stream";

test("compare releases by live CID even when synonyms are sparse or the last CID retires", async () => {
  const scratch = resolve(import.meta.dir, "../../.scratch");
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(resolve(scratch, "compounds-"));
  const before = { ...releases[0], date: "2026-01-01", count: 4 };
  const after = { ...before, date: "2026-01-08", count: 3 };
  const load = async (pin: Release) => resolve(root, pin.date);
  async function fixture(pin: Release, ids: number[], synonyms: string) {
    const dir = await load(pin);
    await mkdir(dir);
    const tables: Record<string, string> = {
      Date: ids.map(id => `${id}\t2005-06-23\n`).join(""),
      Mass: ids.map(id => `${id}\tC2H6O\t46.041864810\t46.041864810\n`).join(""),
      "Synonym-filtered": synonyms,
    };
    for (const key of Object.keys(pin.md5))
      await Bun.write(resolve(dir, `CID-${key}.gz`), gzipSync(tables[key] ?? ""));
  }
  let lines = "";
  const write = async (s: string) => { lines += s; };
  try {
    await fixture(before, [1, 2, 4, 5], "4\tOld name\n");
    await fixture(after, [1, 3, 4], "4\tNew name\n4\tOther name\n");
    await stream({ sha256: "0".repeat(64), labels: {} }, [before], load, write);
    const labels = JSON.parse(lines.trim().split("\n").at(-1)!).labels;
    lines = "";
    await stream({ sha256: "1".repeat(64), labels }, [before, after], load, write);
    const ops = lines.trim().split("\n").map(line => JSON.parse(line));
    expect(ops.filter(o => o.meta).map(o => [o.meta.cid, o.meta.synonyms])).toEqual([
      [3, undefined], [4, ["New name", "Other name"]],
    ]);
    expect(ops.filter(o => o.op === "delete").map(o => o.url)).toEqual([
      "https://pubchem.ncbi.nlm.nih.gov/compound/2", "https://pubchem.ncbi.nlm.nih.gov/compound/5",
    ]);
    expect(ops.at(-1).labels["source.count"]).toBe("3");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
