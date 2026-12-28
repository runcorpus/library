import { $ } from "bun";
import { geography, keys, readPlaces, snapshot } from "./source";

const prefix = "https://www.geonames.org/";
const types = new Map(Object.entries({
  "": "Populated place", PPL: "Populated place", PPLA: "First-order administrative seat",
  PPLA2: "Second-order administrative seat", PPLA3: "Third-order administrative seat",
  PPLA4: "Fourth-order administrative seat", PPLA5: "Fifth-order administrative seat",
  PPLC: "Capital", PPLCD: "Capital of a dependency or special area", PPLCH: "Historical capital",
  PPLF: "Farm village", PPLG: "Seat of government", PPLH: "Historical populated place",
  PPLL: "Populated locality", PPLQ: "Abandoned populated place", PPLR: "Religious populated place",
  PPLS: "Group of populated places", PPLW: "Destroyed populated place",
  PPLX: "Section of a populated place", STLMT: "Israeli settlement",
}));

function plain(text: string) {
  return text.replace(/\s+/gu, " ").trim();
}

function comparable(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[\u2026.!?'"\x60()[\]{}:;,/\\|_–—-]+/g, " ").replace(/\s+/g, " ").trim();
}

function preview(text: string) {
  if (!text || /<[^>]+>|&(?:\w+|#\d+);|\[\[|\{\{/.test(text)) throw Error("Invalid preview " + text);
  if (text.length <= 255) return text;
  const chars = Array.from(text);
  if (chars.length <= 255) return text;
  const space = chars.lastIndexOf(" ", 254);
  return chars.slice(0, space > 0 ? space : 254).join("") + "…";
}

function place(row: string[], names: Map<string, string>) {
  const [id, raw, ascii, other, lat, lon, , code, country] = row;
  const type = types.get(code);
  const latitude = Number(lat), longitude = Number(lon), population = Number(row[14]);
  if (!type || !/^[1-9]\d*$/.test(id) || !lat || !lon || !(Math.abs(latitude) <= 90) ||
      !(Math.abs(longitude) <= 180) || !Number.isSafeInteger(population) || population < 0) {
    throw Error("Invalid populated place " + id);
  }
  const divisions = keys(row).map((key, i) => {
    if (i && (!row[9+i] || (i === 1 && row[10] === "00"))) return;
    return names.get(key) || undefined;
  });
  const [nation, admin1, admin2, admin3, admin4] = divisions;
  if (country && !nation) throw Error("Unknown country " + country);
  const location = [...new Set(divisions.reverse().filter(Boolean))].join(", ");
  const point = latitude + ", " + longitude;
  const name = plain(raw);
  // Real names such as Na and None otherwise look like missing values.
  const qualify = /^(?:\d+|na|n\/a|none|null|undefined|untitled|todo|tbd|placeholder|[.-]+|[a-z]{1,4}[-_]?\d{4,})$/i.test(name);
  const title = preview(!name || /^unknown$/i.test(name) ? type + " at " + point
    : qualify ? name + ", " + (nation || point) : name);
  const description = preview(plain(type + " in " + (location || "the vicinity of " + point)));
  if (comparable(title) === comparable(description)) throw Error("Repeated preview " + id);
  const aliases = new Set([name, ascii, ...other.split(",")].map(plain));
  aliases.delete("");
  aliases.delete(title);
  aliases.delete("Unknown");
  return {
    title, description, feature: code || undefined, country: country || undefined,
    admin1, admin2, admin3, admin4, latitude, longitude, population: population || undefined,
    aliases: aliases.size ? [...aliases] : undefined,
  };
}

// Compare all selected fields because the daily edit feed cannot describe
// every change to a parent division or an embedded alternate name.
function fingerprint(meta: Record<string, unknown>) {
  return Bun.SHA256.hash(JSON.stringify(meta, Object.keys(meta).sort()), "hex");
}

async function baseline(sha: string, expected: number) {
  const prior = new Map<string, string>();
  let cursor = "";
  do {
    const args = cursor ? ["--cursor", cursor] : [];
    const page = await $`corpus scan ${sha} --meta --json --limit 4096 ${args}`.json();
    for (const { url, meta } of page.items) {
      if (!url.startsWith(prefix)) throw Error("Unexpected URL " + url);
      prior.set(url.slice(prefix.length), fingerprint(meta));
    }
    cursor = page.cursor;
  } while (cursor);
  if (prior.size !== expected) throw Error("Incomplete baseline scan");
  return prior;
}

type Context = { sha256: string; labels: Record<string, string> };

export async function stream({ sha256, labels }: Context, dir: string, pin: Record<string, string>) {
  const fresh = sha256 === "0".repeat(64);
  if (!fresh) {
    if (!labels["source.allCountries.zip"] || !(Number(labels["source.count"]) > 0) ||
        labels["source.date"] > pin["source.date"]) throw Error("Incompatible GeoNames baseline");
    if (Object.entries(pin).every(([key, value]) => labels[key] === value)) return;
  }
  const { names, counts, excluded } = await geography(dir);
  const prior = fresh ? undefined : await baseline(sha256, Number(labels["source.count"]));
  const seen = new Set<number>();
  const countries: Record<string, number> = {};
  let derived = 0, written = 0, populated = 0, variants = 0;
  let output = "";
  async function write() {
    await Bun.stdout.write(output);
    output = "";
  }
  await readPlaces(dir, row => {
    if (row[6] !== "P") return;
    const id = row[0], country = row[8];
    if (seen.has(Number(id))) throw Error("Duplicate GeoNames ID " + id);
    seen.add(Number(id));
    if (seen.size % 500000 === 0) console.error("Checked", seen.size, "places");
    const meta = place(row, names);
    if (meta.title !== plain(row[1])) derived++;
    if (meta.population) populated++;
    if (meta.aliases) variants++;
    countries[country] = (countries[country] ?? 0) + 1;
    if (!prior || prior.get(id) !== fingerprint(meta)) {
      output += JSON.stringify({ url: prefix + id, meta }) + "\n";
      written++;
    }
    prior?.delete(id);
    if (output.length >= 262144) return write();
  });
  if (!seen.size) throw Error("Empty GeoNames export");
  for (const [country, count] of counts) {
    if (countries[country] !== count) throw Error("Count mismatch " + country);
  }
  if (prior) for (const id of prior.keys()) {
    output += JSON.stringify({ op: "delete", url: prefix + id }) + "\n";
    if (output.length >= 262144) await write();
  }
  const count = seen.size;
  console.error(JSON.stringify({ count, countries, excluded, populated, variants, written, deleted: prior?.size ?? 0,
    title: { native: count - derived, derived, missing: 0 },
    description: { native: 0, derived: count, missing: 0 } }));
  output += JSON.stringify({ op: "label", labels: { ...pin, "source.count": String(count) } }) + "\n";
  output += JSON.stringify({ op: "flush" }) + "\n";
  await write();
}

if (import.meta.main) {
  const context = JSON.parse(await Bun.stdin.text());
  await snapshot((dir, pin) => stream(context, dir, pin));
}
