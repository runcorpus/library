import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "bun";

const origin = "https://download.geonames.org/export/dump/";
const files = ["allCountries.zip", "countryInfo.txt", "admin1CodesASCII.txt", "admin2Codes.txt"];

// GeoNames replaces the export in place. Pin all four inputs before ingest,
// including the lookup tables, which can change independently of place edits.
export async function snapshot(run: (dir: string, pin: Record<string, string>) => Promise<void>) {
  const root = join(import.meta.dir, "../../.scratch");
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, "geonames-"));
  try {
    const pin: Record<string, string> = {};
    for (const name of files) {
      const path = join(dir, name);
      await $`curl -fsSR --retry 3 --retry-all-errors --connect-timeout 30 --max-time 900 -o ${path} ${origin + name}`;
      const date = (await stat(path)).mtime.toISOString().slice(0, 10);
      if (pin["source.date"] && pin["source.date"] !== date) throw Error("Mixed GeoNames export dates");
      pin["source.date"] = date;
      const hash = new Bun.CryptoHasher("sha256");
      for await (const bytes of Bun.file(path).stream()) hash.update(bytes);
      pin["source." + name] = hash.digest("hex");
    }
    await run(dir, pin);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function readPlaces(dir: string, visit: (row: string[]) => void | Promise<void>) {
  const zip = Bun.spawn(["unzip", "-p", join(dir, "allCountries.zip"), "allCountries.txt"],
    { stdout: "pipe", stderr: "inherit" });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let rest = "";
  try {
    for await (const chunk of zip.stdout) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        const row = line.split("\t");
        if (row.length !== 19) throw Error("Malformed GeoNames row " + row[0]);
        const pending = visit(row);
        if (pending) await pending;
      }
    }
    if (rest + decoder.decode() || await zip.exited !== 0) throw Error("Incomplete GeoNames export");
  } finally {
    if (zip.exitCode === null) zip.kill();
  }
}

export function keys(row: string[]) {
  const [country, , a, b, c, d] = row.slice(8, 14);
  return [country, country+"."+a, country+"."+a+"."+b, country+"."+a+"."+b+"."+c, country+"."+a+"."+b+"."+c+"."+d];
}

export async function geography(dir: string) {
  const names = new Map<string, string>();
  for (const file of files.slice(1)) {
    const lines = (await Bun.file(join(dir, file)).text()).split(/\r?\n/);
    for (const line of lines) {
      if (!line || line.startsWith("#")) continue;
      const row = line.split("\t");
      const name = row[file === "countryInfo.txt" ? 4 : 1]?.trim();
      if (!name || names.has(row[0])) throw Error("Invalid lookup " + row[0]);
      names.set(row[0], name);
    }
  }
  // Only levels one and two have dedicated tables. Resolve deeper divisions
  // from the same export and never guess between conflicting parent names.
  const counts = new Map<string, number>();
  let excluded = 0;
  await readPlaces(dir, row => {
    if (row[6] === "P") {
      counts.set(row[8], (counts.get(row[8]) ?? 0) + 1);
      return;
    }
    excluded++;
    if (row[7] !== "ADM3" && row[7] !== "ADM4") return;
    const key = keys(row)[Number(row[7].at(-1))];
    if (key.endsWith(".")) return;
    const name = row[1].trim();
    names.set(key, names.has(key) && names.get(key) !== name ? "" : name);
  });
  return { names, counts, excluded };
}
