import { decodeXML } from "entities";
import { plain, type Case } from "./source";

export type Marker = {
  number: number;
  parties: string;
  date?: string;
  item?: Case;
};

const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
export function isoDate(s: string) {
  const m = s.match(/\b([a-z]{3,})\.? *,?\s*(\d{1,2})\s*,?\s*((?:17|18|19|20)\d\d)\b/i);
  if (!m) return;
  const month = months.indexOf(m[1].slice(0, 3).toLowerCase()) + 1;
  if (!month || Number(m[2]) < 1 || Number(m[2]) > new Date(Date.UTC(+m[3], month, 0)).getUTCDate()) return;
  return m[3] + "-" + String(month).padStart(2, "0") + "-" + m[2].padStart(2, "0");
}

// The Court's Library identifies the Supreme Court cases in the mixed Dallas
// volumes. The decision is in the last column, not the argument column.
export function earlyCases(guide: string[], volume: number) {
  const result: Marker[] = [];
  let current = 0;
  for (const page of guide) {
    for (const line of page.split("\n")) {
      const title = line.match(/^\s*(\d+) U\. *S\. Reports/i);
      if (title) current = Number(title[1]);
      if (current !== volume) continue;
      const match = line.match(/^\s*(\d+)\s+(.+?)\.{2,}(.+)/);
      if (!match) continue;
      const parties = plain(match[2]);
      const decided = match[3].split(/\.{2,}/).at(-1)!;
      result.push({ number: Number(match[1]), parties, date: isoDate(decided) });
    }
  }
  if (!result.length) throw new Error("No early cases for " + volume);
  return result;
}

// Use the GPO's bibliographic index as a concordance to the same bound
// edition. Only the Court PDF supplies text and document identities. GPO's
// docketId is a research identifier, not the number printed by the Court.
export function catalogCases(xml: string, volume: number) {
  if (!xml.includes("<accessId>USREPORTS-" + volume + "</accessId>") || !xml.trimEnd().endsWith("</mods>")) {
    throw new Error("Invalid GPO volume index " + volume);
  }
  const result: Marker[] = [];
  for (const row of xml.split(/<relatedItem type="constituent"/).slice(1)) {
    if (!row.includes("<granuleClass>CASE</granuleClass>")) continue;
    const title = plain(decodeXML(row.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? ""));
    if (volume === 461 && title === "Erratum (Lind 461) ii (1982)") continue;
    // The CASE granules also index parts of other opinions and entire
    // sections of orders. They cannot delimit individual merits decisions.
    if (/^Appendix(?: [AB])? to Opinion of the Court/i.test(title) ||
        (volume === 446 && /^(?:Amendments to|Letter of Transmittal|Supreme Court of the United States,)/.test(title)) ||
        (volume === 445 && /^Rules Of Procedure/.test(title)) ||
        (volume === 409 && /^(?:Orders,|Reporter.s Note,)/.test(title)) ||
        (volume === 404 && /^(?:Orders from|Amendments of Rules)/.test(title)) ||
        (volume === 330 && /^Rehearing (?:Granted|Denied),/.test(title)) ||
        (volume === 307 && title.startsWith("Hague v. C.I.O., 307 U.S. 496, 307 U.S. 661")) ||
        ([118, 141].includes(volume) && /^Cases Adjudged,/.test(title)) ||
        ([267, 289].includes(volume) && /^Decisions Per Curiam,/.test(title))) continue;
    const citation = title.match(/,?\s+\d{1,3}\s+U\.\s*S\.\s+(\d+).*$/i);
    const parties = plain(title.slice(0, citation?.index));
    const number = parseInt(row.match(/<reportNumber>([^<]+)/)?.[1] ?? citation?.[1] ?? "");
    const date = row.match(/<decisionDate>(\d{4}-\d\d-\d\d)<\/decisionDate>/)?.[1];
    if (!number || !parties) throw new Error("Unresolved GPO reference in " + volume + " " + title);
    result.push({ number, parties, date });
  }
  if (!result.length) throw new Error("Empty GPO volume index " + volume);
  return result;
}

// Page labels in scans are often missing. A run of nearby running heads
// establishes the offset. Re-estimate locally for star paging, insertions,
// blank leaves and the numbering gap before the orders.
function label(page: string) {
  const lines = page.trimStart().split("\n", 10).map(plain).filter(Boolean);
  const leading = lines[0]?.match(/^\[?\s*\*?(\d{1,4})(?:\s|$)/);
  if (leading && +leading[1] < 1750) return +leading[1];
  for (const line of lines.slice(0, 5)) {
    const tail = line.match(/(?:^|\s)\*?(\d{1,4})$/);
    if (tail && +tail[1] < 1750 && !/TERM,?\s+\d+$/i.test(line)) return +tail[1];
  }
}

function mode(offsets: (number | undefined)[], threshold: number) {
  const counts = new Map<number, number>();
  let best: number | undefined;
  for (const v of offsets) {
    if (v == null) continue;
    const n = (counts.get(v) ?? 0) + 1;
    counts.set(v, n);
    if (n >= threshold) {
      best = v;
      threshold = n + 1;
    }
  }
  return best;
}

export function pagination(pages: string[], early = false) {
  const offsets = pages.map((page, i) => {
    const n = label(page);
    if (n) return i - n;
  });
  const usual = mode(offsets, 3);
  const numbers = pages.map((_, i) => {
    if (early) {
      // Early reprints frequently fit parts of two original pages on one
      // leaf, so a single fixed offset can drift by hundreds of pages.
      const near = offsets.slice(Math.max(0, i - 7), i + 8).filter(v => v != null).sort((a, b) => a - b);
      if (near.length >= 3) {
        const center = near[Math.floor(near.length / 2)];
        const here = offsets[i];
        return i - (here != null && Math.abs(here - center) < 4 ? here : center);
      }
    }
    const local = mode(offsets.slice(Math.max(0, i - 6), i + 7), 3);
    if (local != null) return i - local;
    const wide = mode(offsets.slice(Math.max(0, i - 25), i + 26), 3);
    if (wide != null) return i - wide;
    if (usual != null) return i - usual;
  });
  return numbers;
}

function tokens(s: string) {
  return plain(s.toLowerCase().replace(/\bet al\b/g, " ").replace(/[^\p{L}]+/gu, " "))
    .split(" ").filter(t => t.length > 2 && !/^(?:and|the|for|inc|company|petitioners?)$/.test(t));
}

export function locate(marks: Marker[], pages: string[], numbers: (number | undefined)[], first?: number) {
  const keys = pages.map(s => s.toLowerCase().replace(/[^\p{L}]/gu, ""));
  const heads = pages.map(label);
  const starts: { position: number; marker: Marker }[] = [];
  let previous = first ?? 0;
  for (const marker of marks.toSorted((a, b) => a.number - b.number)) {
    let position: number | undefined;
    if (marker.item?.page) position = marker.item.page - 1;
    else if (first != null && marker.number === 1) position = first;
    else {
      const words = tokens(marker.parties);
      let best = -Infinity;
      for (let i = previous; i < pages.length; i++) {
        const n = numbers[i];
        if (n == null || !keys[i]) continue;
        const distance = Math.abs(n - marker.number);
        if (distance > 20) continue;
        const found = words.filter(w => keys[i].includes(w)).length;
        const score = Math.min(3, found) * 1.5 - distance + (heads[i] === marker.number ? 0.8 : 0)
          + (pages[i].includes("*" + marker.number + "]") ? 2 : 0);
        if (score > best) {
          best = score;
          position = i;
        }
      }
    }
    if (position == null || position >= pages.length) {
      throw new Error("Page not located " + marker.number + " " + marker.parties);
    }
    starts.push({ position, marker });
    previous = position;
  }
  return starts.sort((a, b) => a.position - b.position);
}
