import { filingUrl, plain, titleFor } from "../shared";
import { count, path, readPart, type Plan } from "./partition";

// Index rows end after filed. Submissions also carry period, tickers and items.
type Row = [accession: string, cik: string, name: string, form: string, filed: string,
  period?: string, tickers?: string[], items?: string];
const descriptions: Record<string, string> = {
  "10-K": "Annual report", "10-Q": "Quarterly report", "8-K": "Current report",
  "20-F": "Annual or registration report for a foreign private issuer",
  "6-K": "Report of a foreign private issuer", "4": "Statement of changes in beneficial ownership",
  "3": "Initial statement of beneficial ownership", "5": "Annual statement of beneficial ownership",
  "13F-HR": "Institutional investment manager holdings report",
  "DEF 14A": "Definitive proxy statement", "D": "Notice of an exempt securities offering",
  "S-1": "Securities registration statement", "NPORT-P": "Public fund portfolio report",
};
function unique(values: string[], exclude = "") {
  const set = new Set(values);
  set.delete("");
  set.delete(exclude);
  return [...set].sort();
}
export function documentFor(rows: Row[]) {
  const indexes: Row[] = [], filings: Row[] = [];
  for (const row of rows) (row.length === 5 ? indexes : filings).push(row);
  // Submissions includes test and unavailable entries. Require a public
  // master-index row and anchor joint filings at the lowest indexed CIK.
  if (!indexes.length) return;
  const first = indexes.reduce((a, b) => a[1] <= b[1] ? a : b);
  const [accession, cik, rawName, rawForm, filed] = first;
  const profile = filings.find(r => r[1] === cik);
  const form = plain(rawForm || profile?.[3] || "");
  const otherForms = unique(indexes.map(r => plain(r[3])), form);
  const company = plain(rawName || profile?.[2] || "") || "CIK " + cik;
  const names = unique(rows.map(r => plain(r[2])), company);
  const otherCiks = unique(rows.map(r => r[1]), cik);
  const tickers = unique(filings.flatMap(r => r[6] || []));
  const periods = unique(filings.map(r => r[5] || ""));
  const items = unique(filings.flatMap(r => r[7]?.split(",") || []));
  const amended = form.endsWith("/A");
  const base = form.replace(/\/A$/, "");
  const kind = descriptions[base] || "SEC filing on Form " + base;
  const title = titleFor(company, " · " + form + " · " + filed);
  const period = periods.length === 1 ? periods[0] : "";
  const when = period ? (["10-Q","10-K"].includes(base) ? " for the period ended " : " dated ") + period : "";
  const description = kind + when + (amended ? " (amendment)" : "") + ". SEC accession " + accession + ".";
  if (!form || !/^\d{4}-\d\d-\d\d$/.test(filed) || !/^\d{10}$/.test(cik) ||
      title === description || Array.from(description).length > 255 || Array.from(title).length > 255)
    throw Error("Invalid filing " + JSON.stringify(rows));

  return {
    url: filingUrl(cik, accession),
    meta: {
      title, description, cik, company, form, filed, accession,
      ...(otherForms.length && { otherForms }), ...(tickers.length && { tickers }), ...(period && { period }),
      ...(periods.length > 1 && { periods }), ...(items.length && { items }),
      ...(otherCiks.length && { otherCiks }), ...(names.length && { otherNames: names }),
    },
    source: filings.length ? "both" : "indexOnly",
  } as const;
}

type Stats = ReturnType<typeof stats>;
const stats = () => ({ both: 0, indexOnly: 0, submissionsOnly: 0, joint: 0, shortened: 0, deleted: 0, unchanged: 0 });

export function* changes(lines: string[], incremental: boolean, totals: Stats = stats()) {
  const groups = new Map<string, { before: Row[]; after: Row[] }>();
  for (const line of lines) {
    const row: Row = JSON.parse(line.slice(line.indexOf("\t") + 1));
    let group = groups.get(row[0]);
    if (!group) groups.set(row[0], group = { before: [], after: [] });
    if (incremental && line[0] !== "+") group.before.push(row);
    if (!incremental || line[0] !== "-") group.after.push(row);
  }
  for (const { before, after } of groups.values()) {
    const prev = before.length ? documentFor(before) : undefined;
    const next = after.length ? documentFor(after) : undefined;
    if (prev && prev.url !== next?.url) {
      totals.deleted++;
      yield { op: "delete", url: prev.url };
    }
    if (!next) {
      if (after.length) totals.submissionsOnly++;
      continue;
    }
    const { source, url, meta } = next;
    if (prev?.url === url && Bun.deepEquals(prev.meta, meta)) {
      totals.unchanged++;
      continue;
    }
    totals[source]++;
    if (meta.otherCiks) totals.joint++;
    if (meta.title.includes("… ·")) totals.shortened++;
    yield { url, meta };
  }
}

async function build() {
  const { sha256, labels } = JSON.parse(await Bun.stdin.text());
  const { version, base, parts }: Plan = await Bun.file(path("ready.json")).json();
  if (!/^edgar\/1\/[a-f0-9]{64}$/.test(version) || !/^[a-f0-9]{64}$/.test(sha256))
    throw Error("Invalid EDGAR build context");
  const fresh = sha256 === "0".repeat(64);
  const snapshot = labels["source.snapshot"];
  const cursor = Number(labels["source.next"]);
  if (!fresh && snapshot === version && cursor === count) return;
  const continuing = !fresh && snapshot === version;
  if (parts.length !== count || (base ? fresh || snapshot !== base || cursor !== count : !fresh && !continuing))
    throw Error("EDGAR baseline mismatch. Prepare from the completed snapshot or rebuild.");
  const start = continuing ? cursor : 0;
  if (!Number.isInteger(start) || start < 0 || start >= count) throw Error("Invalid partition checkpoint");
  const totals = stats();
  let output = "";
  for (let i = start; i < count; i++) {
    const file = base ? path(i + ".gz") : path("state", i + ".gz");
    for (const change of changes(await readPart(file, parts[i]), !!base, totals)) {
      output += JSON.stringify(change) + "\n";
      if (output.length >= 262144) {
        await Bun.stdout.write(output);
        output = "";
      }
    }
    // Apply a delta atomically. Only full imports have intermediate checkpoints.
    if (base && i + 1 < count) continue;
    const checkpoint = { "source.snapshot": version, "source.next": String(i + 1) };
    output += JSON.stringify({ op: "label", labels: checkpoint }) + "\n";
    if (i + 1 < count) output += '{"op":"flush"}\n';
    await Bun.stdout.write(output);
    output = "";
  }
  const counts = { native: 0, derived: totals.both + totals.indexOnly, missing: 0 };
  console.error(JSON.stringify({ ...totals, title: { ...counts, shortened: totals.shortened },
    description: { ...counts, shortened: 0 } }));
}

if (import.meta.main) await build();
