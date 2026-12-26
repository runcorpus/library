import { directory, filingUrl, plain, titleFor } from "../shared";
import { cache, pending, ready, sources, version } from "./archive";

type Fact = {
  accn: string; form: string; filed: string; start?: string; end: string;
  fy?: number; fp?: string; frame?: string; val: string;
};
type Concept = { label?: string; units: Record<string, Fact[]> };
type Issuer = { cik: string | number; entityName: string; facts: Record<string, Record<string, Concept>> };
type Profile = { cik: string; name: string; tickers?: string[]; formerNames?: { name: string }[] };
type Filing = { form: string; filed: string; lines: Set<string> };

function issuerId(cik: string | number) {
  return String(cik).padStart(10, "0");
}

const day = /^\d{4}-\d\d-\d\d$/;
const header = "Concept\tLabel\tUnit\tValue\tStart\tEnd\tFiscal year\tFiscal period\tFrame";
export function documents(cik: string, json: string, submission?: string) {
  // Quote numeric tokens before parsing so decimals and large integers never
  // round through a JavaScript Number. SEC strings escape embedded quotes.
  const issuer: Issuer = JSON.parse(json.replace(/"val"\s*:\s*(-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?)(?=[,}\s])/g, '"val":"$1"'));
  if (!Object.keys(issuer).length) return [];
  if ((issuer.cik != null && issuerId(issuer.cik) !== cik) || !issuer.facts) throw Error("Invalid Company Facts issuer " + cik);
  const filings = new Map<string, Filing>();
  for (const [taxonomy, concepts] of Object.entries(issuer.facts)) {
    for (const [name, concept] of Object.entries(concepts)) {
      for (const [unit, observations] of Object.entries(concept.units)) {
        const prefix = [taxonomy + ":" + name, plain(concept.label), unit].join("\t");
        for (const { accn, form, filed, val, start, end, fy, fp, frame } of observations) {
          if (!/^\d{10}-\d{2}-\d{6}$/.test(accn) || !form || !day.test(filed) ||
              !day.test(end) || (start && !day.test(start)) || typeof val !== "string" || !val || !unit) {
            throw Error("Invalid financial fact for " + cik + " " + accn + " " + name);
          }
          let filing = filings.get(accn);
          if (!filing) {
            filing = { form, filed, lines: new Set() };
            filings.set(accn, filing);
          }
          if (filing.form !== form || filing.filed !== filed) throw Error("Conflicting filing " + accn);
          filing.lines.add([prefix, val, start, end, fy, fp, frame].join("\t"));
        }
      }
    }
  }
  if (!filings.size) return [];
  const profile: Profile | undefined = submission && JSON.parse(submission);
  if (profile && issuerId(profile.cik) !== cik) throw Error("Submissions mismatch for " + cik);
  const company = plain(issuer.entityName) || plain(profile?.name) || "CIK " + cik;
  const tickers = [...new Set(profile?.tickers?.map(plain).filter(Boolean))];
  const names = new Set([plain(profile?.name), ...(profile?.formerNames ?? []).map(n => plain(n.name))]);
  names.delete(company);
  names.delete("");

  return [...filings].map(([accession, { form, filed, lines }]) => {
    const title = titleFor(company, " · " + form + " · " + filed);
    const amended = form.endsWith("/A");
    const description = (amended ? "Amended filing with " : "Filing with ") +
      lines.size + (lines.size === 1 ? " reported financial fact" : " reported financial facts") +
      " for CIK " + cik + ". SEC accession " + accession + ".";
    if (title === description || [title, description].some(t => !t.trim() || Array.from(t).length > 255 || /[\p{Cc}]/u.test(t))) {
      throw Error("Invalid title or description for " + cik + " " + accession);
    }

    return {
      url: filingUrl(cik, accession),
      meta: {
        title, description, cik, company, ...(tickers.length && { tickers }),
        ...(names.size && { otherNames: [...names] }), form, filed, accession, amended, facts: lines.size,
      },
      body: { filetype: "txt", data_type: "text/plain", data: [header, ...lines].join("\n") },
    };
  });
}

type IssuerState = { fingerprint: string; filings: Record<string, string> };
type State = { version: string; issuers: Record<string, IssuerState> };
type Document = ReturnType<typeof documents>[number];

export function reconcile(cik: string, docs: Document[], previous?: IssuerState) {
  const filings: Record<string, string> = {};
  const changes: (Document | { op: "delete"; url: string })[] = [];
  for (const doc of docs) {
    const id = doc.meta.accession;
    filings[id] = Bun.SHA256.hash(JSON.stringify(doc), "hex");
    if (filings[id] !== previous?.filings[id]) changes.push(doc);
  }
  for (const id in previous?.filings) {
    if (!(id in filings)) changes.push({ op: "delete", url: filingUrl(cik, id) });
  }
  return { filings, changes };
}

const emit = (row: unknown) => Bun.stdout.write(JSON.stringify(row) + "\n");
async function build() {
  const { sha256, labels } = JSON.parse(await Bun.stdin.text());
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw Error("Invalid STREAM context");
  const plan: { version: string; base?: string } = await Bun.file(ready).json();
  if (plan.version !== version()) throw Error("Company Facts archives changed during build");
  const fresh = sha256 === "0".repeat(64);
  const cursor = fresh ? "" : labels["source.cursor"];
  const snapshot = labels["source.snapshot"];
  if (!fresh && snapshot === plan.version && cursor === "") return;
  if (plan.base ? fresh || snapshot !== plan.base || cursor !== "" : !fresh && snapshot !== plan.version)
    throw Error("Company Facts baseline mismatch. Run bun run build.");
  const old: State | undefined = plan.base
    ? JSON.parse(new TextDecoder().decode(Bun.gunzipSync(await Bun.file(cache).bytes()))) : undefined;
  if (old && old.version !== plan.base) throw Error("Stale Company Facts cache");
  const { facts, submissions } = await sources(directory);
  if (!fresh && !old && !facts.entries.has(cursor)) throw Error("Invalid issuer checkpoint");

  const issuers: State["issuers"] = {};
  const ids = [...new Set([...facts.entries.keys(), ...Object.keys(old?.issuers ?? {})])].sort();
  let count = 0, figures = 0, empty = 0, shortened = 0, unmatched = 0, deleted = 0, skipped = 0;
  for (const [i, cik] of ids.entries()) {
    const previous = old?.issuers[cik];
    const present = facts.entries.has(cik);
    const fingerprint = await facts.fingerprint(cik) + "/" + await submissions.fingerprint(cik);
    if (previous?.fingerprint === fingerprint) {
      issuers[cik] = previous;
      skipped++;
      continue;
    }
    const profile = await submissions.read(cik);
    const docs = present ? documents(cik, (await facts.read(cik))!, profile) : [];
    if (present && !docs.length) empty++;
    if (docs.length && !profile) {
      // SEC test record, without a public EDGAR filing or issuer profile.
      if (cik !== "0001695562" || docs.length !== 1 || docs[0].meta.accession !== "0001695562-26-200010")
        throw Error("Missing SEC submissions profile for " + cik);
      console.error(JSON.stringify({ excludedTestFiling: docs[0].url, figures: docs[0].meta.facts }));
      unmatched++;
      docs.length = 0;
    }
    const { filings, changes } = reconcile(cik, docs, previous);
    if (present) issuers[cik] = { fingerprint, filings };
    // Reconstruct the cache for checkpointed issuers without re-emitting them.
    if (cik <= cursor) continue;
    for (const change of changes) {
      if ("op" in change) deleted++;
      else {
        count++;
        figures += change.meta.facts;
        if (change.meta.title.includes("… ·")) shortened++;
      }
      await emit(change);
    }
    // Only initial imports checkpoint mid-stream. Changes and removals commit together.
    if (!old && i + 1 < ids.length && (i + 1) % 1000 === 0) {
      console.error(JSON.stringify({ cik, issuersThrough: i + 1, count, figures }));
      await emit({ op: "label", labels: { "source.snapshot": plan.version, "source.cursor": cik } });
      await emit({ op: "flush" });
    }
  }
  if (!Object.values(issuers).some(issuer => Object.keys(issuer.filings).length))
    throw Error("Empty Company Facts release");
  const counts = { native: 0, derived: count, missing: 0 };
  console.error(JSON.stringify({ issuers: facts.entries.size, skipped, count, deleted, figures, empty, unmatched,
    title: { ...counts, shortened }, description: { ...counts, shortened: 0 } }));
  // SEC can repackage the ZIPs or edit unrelated profile fields. Refresh
  // the fingerprints without publishing a label-only snapshot in that case.
  const unchanged = old && count === 0 && deleted === 0;
  const state = { version: unchanged ? old.version : plan.version, issuers };
  await Bun.write(pending, Bun.gzipSync(JSON.stringify(state), { level: 1 }));
  if (unchanged) return;
  await emit({ op: "label", labels: { "source.snapshot": plan.version, "source.cursor": "" } });
}
if (import.meta.main) await build();
