import { context, emit, plain, preview } from "../_lib/common";
import { catalog } from "./catalog";
import { archive, dailyFiles, inventory } from "./source";
import { execFileSync } from "node:child_process";

const listingPrefix = "https://accessgudid.nlm.nih.gov/devices/";

// Only extract the simple text fields below. In particular, never index the
// GMDN vocabulary, contacts, free-form descriptions or company DUNS numbers.
function device(xml: string) {
  const primary = [...xml.matchAll(/<identifier>([\s\S]*?)<\/identifier>/g)].filter((m) =>
    m[1].includes("<deviceIdType>Primary</deviceIdType>"),
  );
  if (primary.length !== 1) throw new Error("Expected one primary identifier");
  const identifier = plain(primary[0][1].match(/<deviceId>([^<]+)</)?.[1] || "");
  if (!identifier) throw new Error("Missing primary identifier");
  const url = listingPrefix + encodeURIComponent(identifier);
  const recordStatus = xml.match(/<deviceRecordStatus>([^<]+)</)?.[1];
  if (recordStatus === "Deactivated") return { op: "delete", url };
  if (recordStatus !== "Published") throw new Error("Unknown record status at " + url);
  const company = plain(xml.match(/<companyName>([^<]*)</)?.[1] || "");
  const brand = plain(xml.match(/<brandName>([^<]*)</)?.[1] || "");
  const model = plain(xml.match(/<versionModelNumber>([^<]*)</)?.[1] || "");
  const catalog = plain(xml.match(/<catalogNumber>([^<]*)</)?.[1] || "");
  const status = xml.match(/<deviceCommDistributionStatus>([^<]*)</)?.[1];
  const version = Number(xml.match(/<publicVersionNumber>(\d+)</)?.[1]);
  const codes = [...xml.matchAll(/<productCode>([^<]+)</g)].map((m) => m[1]);
  const submissions = [...xml.matchAll(/<submissionNumber>([^<]+)</g)].map((m) => m[1]);
  if (!version) throw new Error("Missing version at " + url);
  const summary = [
    company || "FDA device listing",
    model && "Model " + model,
    status || "Record version " + version,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    url,
    meta: {
      ...preview((brand || "Medical device") + " · " + identifier, summary),
      identifier,
      company: company || undefined,
      brand: brand || undefined,
      model: model || undefined,
      catalog: catalog || undefined,
      status,
      version,
      codes: codes.length ? codes : undefined,
      submissions: submissions.length ? submissions : undefined,
    },
  };
}

async function ingest(xml: string, full: boolean) {
  const expected = Number(xml.match(/<numberRecordXML>(\d+)</)?.[1]);
  const records = new Map<string, ReturnType<typeof device>>();
  for (const m of xml.matchAll(/<device(?:\s[^>]*)?>[\s\S]*?<\/device>/g)) {
    const doc = device(m[0]);
    if (records.has(doc.url) || (full && "op" in doc)) throw new Error("Invalid input at " + doc.url);
    records.set(doc.url, doc);
  }
  if (records.size !== expected || !xml.trimEnd().endsWith("</gudid>"))
    throw new Error("Incomplete XML part");
  const writer = Bun.stdout.writer();
  for (const doc of records.values()) writer.write(JSON.stringify(doc) + "\n");
  await writer.flush();
  return records.size;
}

async function identifiers({ base, labels }: Awaited<ReturnType<typeof context>>) {
  const { full, updates } = await inventory();
  const loading = !base || !!labels["source.pending"];
  const since = loading ? full.start : labels["source.cursor"];
  if (!/^\d{8}$/.test(since)) throw new Error("Missing device release cursor");
  const dates = await dailyFiles(updates, since, loading);
  const pending = [...dates.keys()].filter((d) => d > since || (loading && d === since)).sort();
  const last = updates
    .map((f) => f.end)
    .sort()
    .at(-1)!;
  if (last < since) throw new Error("Update inventory predates the baseline");
  for (
    let day = new Date(since.replace(/(\d{4})(..)(..)/, "$1-$2-$3"));
    ;
    day.setUTCDate(day.getUTCDate() + 1)
  ) {
    const key = day.toISOString().slice(0, 10).replaceAll("-", "");
    if (key > last) break;
    if ((loading || key > since) && day.getUTCDay() % 6 !== 0 && !dates.has(key)) {
      throw new Error(
        "Missing GUDID day " +
          key +
          ". Restore the intervening releases or rebuild from the latest full release.",
      );
    }
  }

  if (loading) {
    const path = await archive(full);
    const parts = execFileSync("unzip", ["-Z1", path], { encoding: "utf8" })
      .trim()
      .split("\n")
      .map((name) => ({ name, n: Number(name.match(/_Part(\d+)_/)?.[1]) }))
      .sort((a, b) => a.n - b.n);
    const release = "gudid-v2/" + full.start + "/" + full.md5;
    const resume = base ? Number(labels["source.part"]) : 0;
    let processed = base ? Number(labels["source.processed"]) : 0;
    if (
      base &&
      (labels["source.pending"] !== release || !Number.isInteger(resume) || resume < 1 || resume > parts.length)
    )
      throw new Error("Mismatched GUDID checkpoint");
    for (const [i, { name, n }] of parts.entries()) {
      if (n !== i + 1 || !name.includes("_Of_" + parts.length + "_")) throw new Error("Invalid part sequence");
      if (n <= resume) continue;
      const xml = execFileSync("unzip", ["-p", path, name], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
      processed += await ingest(xml, true);
      console.error({ part: n, processed });
      if (n < parts.length || pending.length) {
        await emit({
          op: "label",
          labels: {
            "source.pending": release,
            "source.part": String(n),
            "source.processed": String(processed),
          },
        });
        await emit({ op: "flush" });
      }
    }
    if (processed !== full.count) throw new Error("Incomplete full release");
  }

  for (const date of pending) {
    let count = 0;
    for (const bytes of dates.get(date)!) count += await ingest(new TextDecoder().decode(bytes), false);
    console.error({ date, count });
    await emit({
      op: "label",
      labels: { "source.cursor": date, "source.pending": "", "source.part": "", "source.processed": "" },
    });
    if (date !== last) await emit({ op: "flush" });
  }
  if (loading && !pending.length)
    await emit({
      op: "label",
      labels: { "source.cursor": since, "source.pending": "", "source.part": "", "source.processed": "" },
    });
  return loading || pending.length > 0;
}

const state = await context();
const refresh = process.env.FDA_DEVICE_REFRESH || "all";
if (!["all", "identifiers", "decisions", "classifications", "inventory"].includes(refresh))
  throw new Error("Unknown device refresh " + refresh);
if (refresh === "inventory" && (!state.base || state.labels["source.pending"] || !state.labels["source.catalog.records"]))
  throw new Error("Inventory recovery requires a complete device snapshot");
if (!state.base || state.labels["source.pending"] || refresh === "all" || refresh === "identifiers") {
  // Persist the last complete day before reading any openFDA exports.
  if (await identifiers(state)) await emit({ op: "flush" });
} else if (!/^\d{8}$/.test(state.labels["source.cursor"])) {
  throw new Error("Missing device release cursor");
}
await catalog({ ...state, prefix: listingPrefix }, refresh);
