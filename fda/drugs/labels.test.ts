import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fingerprint } from "../_lib/inventory";

const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const row = (n: number, version = "1") => ({ id: id(n), set_id: id(n), effective_time: "20261201", version });
const name = (n: number) => "drug-label-" + String(n).padStart(4, "0") + "-of-0014.json.zip";

// Each invocation reads a fresh manifest and shares only the on-disk cache.
// Serve real ZIPs and honor conditional GETs at the fetch boundary.
const run = `
  import { labelPrefix, labelSource } from "${import.meta.dir}/labels";
  import { reconcileSources } from "${import.meta.dir}/../_lib/snapshot";
  globalThis.fetch = async (url, { headers }) => {
    const name = url.split("/").pop();
    const data = await Bun.file(name).bytes();
    const etag = '"' + Bun.SHA256.hash(data, "hex") + '"';
    if (headers?.["If-None-Match"] === etag) return new Response(null, {status: 304});
    console.error("GET", name);
    return new Response(data, {headers: {etag}});
  };
  await reconcileSources([{key: "labels", prefix: labelPrefix, due: true, load: labelSource}]);
`;

test("label refresh reuses only checked partitions and checkpoints the complete latest set", async () => {
  const root = join(import.meta.dir, "../../.scratch");
  await mkdir(root, { recursive: true });
  const cwd = await mkdtemp(join(root, "label-test-"));
  const parts = Array.from({ length: 14 }, (_, i) => [row(i + 1)]);
  let date = "2026-12-01";
  async function refresh(replace: number[]) {
    const total = parts.flat().length;
    let skip = 0;
    const partitions = [];
    for (const [i, results] of parts.entries()) {
      const records = results.length;
      const meta = { last_updated: date, results: { skip, limit: records, total } };
      skip += records;
      if (replace.includes(i + 1)) {
        const json = JSON.stringify({ meta, results }, null, 2);
        const zip = new Bun.Archive({ "labels.json": json }, { format: "zip" });
        await Bun.write(join(cwd, name(i + 1)), zip);
      }
      partitions.push({ file: "https://download.open.fda.gov/drug/label/" + name(i + 1), records });
    }
    const label = { export_date: date, total_records: total, partitions };
    const manifest = join(cwd, "manifest.json");
    await Bun.write(manifest, JSON.stringify({ results: { drug: { label } } }));
    const child = Bun.spawnSync([process.execPath, "-e", run], {
      cwd, env: { ...process.env, FDA_CACHE: "", FDA_MANIFEST: manifest },
      stdin: Buffer.from(JSON.stringify({ sha256: "0".repeat(64), labels: {} })),
    });
    const log = child.stderr.toString();
    const gets = [...log.matchAll(/^GET (.*)$/gm)].map(m => m[1]);
    const ops = child.stdout.toString().trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
    const docs = ops.filter(item => item.url).map(item => [item.url, fingerprint(item.meta)]).sort();
    return { gets, ops, docs, log, status: child.exitCode };
  }

  const all = parts.map((_, i) => i + 1);
  const cache = join(cwd, ".corpus/fda");
  try {
    const first = await refresh(all);
    expect(first.status, first.log).toBe(0);
    date = "2026-12-02";
    const version = "100000000000000000001";
    parts[13].push(row(1, version));
    const update = await refresh([14]);
    expect(update.gets).toEqual([name(14)]);
    expect(update.status, update.log).toBe(0);
    expect(update.log.match(/archive skipped/g)).toHaveLength(13);
    expect(update.ops.find(item => item.meta?.set_id === id(1)).meta.version).toBe(version);
    expect(update.ops.at(-1).labels["source.labels.records"]).toBe("14");

    // A lost validator must force header checks even if a summary exists.
    await rm(join(cache, "validators", name(1) + ".json"));
    const unverified = await refresh([]);
    expect(unverified.gets).toEqual([name(1)]);
    expect(unverified.log).toContain("Mismatched release");
    expect(unverified.ops).toEqual([]);
    expect((await refresh([])).ops).toEqual([]);

    // Repack the same rows with current export headers for a strict cold import.
    await rm(cache, { recursive: true });
    const clean = await refresh(all);
    expect(clean.status, clean.log).toBe(0);
    expect(clean.docs).toEqual(update.docs);
    const repeat = await refresh([]);
    expect(repeat.gets).toEqual([]);
    expect(repeat.docs).toEqual(clean.docs);

    await rm(join(cache, "validators", name(2) + ".json"));
    await Bun.write(join(cache, "labels/3.json"), await Bun.file(join(cache, "labels/4.json")).bytes());
    const repair = await refresh([]);
    expect(repair.gets).toEqual([name(2), name(4)]);
    expect(repair.docs).toEqual(clean.docs);

    // Move one row across the last boundary but leave the last ZIP stale.
    parts[12].push(parts[13].shift()!);
    const stale = await refresh([13]);
    expect(stale.gets).toEqual([name(13), name(14)]);
    expect(stale.log).toContain("Mismatched release");
    expect(stale.status).not.toBe(0);
    expect(stale.ops).toEqual([]);
    const resumed = await refresh([14]);
    expect(resumed.gets).toEqual([name(14)]);
    expect(resumed.docs).toEqual(clean.docs);

    // A new digest cannot use the old projection, even at the same position.
    parts[13][0] = row(1);
    const tied = await refresh([14]);
    expect(tied.log).toContain("Tied label versions");
    expect(tied.ops).toEqual([]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
