import { sources } from "./archive";

type Fact = {
  accn: string; form: string; filed: string; start?: string; end: string;
  fy?: number; fp?: string; frame?: string; val: string;
};
type Concept = { label?: string; units: Record<string, Fact[]> };
type Issuer = { cik: string | number; entityName: string; facts: Record<string, Record<string, Concept>> };
type Profile = { cik: string; name: string; tickers?: string[]; formerNames?: { name: string }[] };
type Filing = { form: string; filed: string; lines: Set<string> };

function plain(value?: string) {
  return (value ?? "").replace(/<[^>]*>/g, " ").replace(/&amp;/gi, "&").replace(/\s+/gu, " ").trim();
}

function titleFor(name: string, suffix: string) {
  const letters = Array.from(name);
  const available = 255 - Array.from(suffix).length;
  if (letters.length <= available) return name + suffix;
  const end = letters.lastIndexOf(" ", available - 1);
  return letters.slice(0, end > 0 ? end : available - 1).join("") + "…" + suffix;
}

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
    const path = Number(cik) + "/" + accession.replaceAll("-", "");
    return {
      url: "https://www.sec.gov/Archives/edgar/data/" + path + "/" + accession + "-index.htm",
      meta: {
        title, description, cik, company, ...(tickers.length && { tickers }),
        ...(names.size && { otherNames: [...names] }), form, filed, accession, amended, facts: lines.size,
      },
      body: { filetype: "txt", data_type: "text/plain", data: [header, ...lines].join("\n") },
    };
  });
}

const emit = (row: unknown) => Bun.stdout.write(JSON.stringify(row) + "\n");
async function build() {
  const { sha256, labels } = JSON.parse(await Bun.stdin.text());
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw Error("Invalid STREAM context");
  const { facts, submissions } = await sources(process.env.SEC_ARCHIVES || ".corpus");
  const version = "facts/1/" + facts.sha256 + "/" + submissions.sha256;
  const fresh = sha256 === "0".repeat(64);
  if (!fresh && labels["source.snapshot"] !== version) throw Error("Source changed. Run bun run build for a full refresh.");
  const cursor = fresh ? "" : labels["source.cursor"];
  if (!fresh && cursor === "") return;
  if (!fresh && !facts.entries.has(cursor)) throw Error("Invalid issuer checkpoint");
  const ids = [...facts.entries.keys()].sort();
  let count = 0, figures = 0, empty = 0, shortened = 0, unmatched = 0;
  for (const [i, cik] of ids.entries()) {
    if (cik <= cursor) continue;
    const profile = await submissions.read(cik);
    const docs = documents(cik, (await facts.read(cik))!, profile);
    if (!docs.length) empty++;
    else if (!profile) {
      // SEC test record, without a public EDGAR filing or issuer profile.
      if (cik !== "0001695562" || docs.length !== 1 || docs[0].meta.accession !== "0001695562-26-200010") {
        throw Error("Missing SEC submissions profile for " + cik);
      }
      console.error(JSON.stringify({ excludedTestFiling: docs[0].url, figures: docs[0].meta.facts }));
      unmatched++;
      docs.length = 0;
    }
    for (const doc of docs) {
      count++;
      figures += doc.meta.facts;
      if (doc.meta.title.includes("… ·")) shortened++;
      await emit(doc);
    }
    const last = i === ids.length - 1;
    if (last || (i + 1) % 1000 === 0) {
      const counts = { native: 0, derived: count, missing: 0 };
      console.error(JSON.stringify({ cik, issuersThrough: i + 1, count, figures, empty, unmatched,
        title: { ...counts, shortened }, description: { ...counts, shortened: 0 } }));
      await emit({ op: "label", labels: { "source.snapshot": version, "source.cursor": last ? "" : cik } });
      if (!last) await emit({ op: "flush" });
    }
  }
}
if (import.meta.main) await build();
