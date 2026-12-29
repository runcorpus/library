import { clean, type Entry, type Fields } from "./documents";
import { byline, caseFields, ligatures, opinion, uniquePages } from "./opinions";
import { catalogCases, earlyCases, isoDate, locate, pagination, type Marker } from "./pagination";
import { plain, type Case, type Source } from "./source";

const cite = (v: number, n: number) => v + " U.S. " + n;
const numberOf = (c: Case) => Number(c.citation?.split(" ").at(-1));
const isOrder = (item: Case) => item.type === "Opinion relating to an order";
const asDocket = (s?: string) => s?.replace(/[—–−]/g, "-").replace(/\s*-\s*/g, "-").replace(/\s*,\s*/, ", ");

// The GPO index interleaves rule appendices with opinions in these releases.
// Keep the Court's promulgation orders and statements separately from the
// revised rule books. Coordinates are the physical PDF page and printed folio.
type Supplement = [number, number, number, string, string, string?];
const supplements: Record<number, { leaves: number; from: number; entries: Supplement[] }> = {
  346: { leaves: 931, from: 813, entries: [
    [813, 814, 941, "Amendment to Federal Rule of Criminal Procedure 37", "1954-04-12"],
    [817, 819, 945, "Order adopting revised Rules of the Supreme Court", "1954-04-12"],
  ] },
  404: { leaves: 1080, from: 984, entries: [
    [984, 984, 1066, "Amendments of Rules 16 and 24 of the Supreme Court", "1971-11-22"],
  ] },
  409: { leaves: 1187, from: 1078, entries: [
    [1078, 1080, 1132, "Statement on the proposed Federal Rules of Evidence", "", "Douglas"],
  ] },
  445: { leaves: 989, from: 877, entries: [
    [878, 878, 976, "Order prescribing rules for misdemeanor trials before United States magistrates", "1980-04-14"],
    [886, 886, 984, "Order adopting amendments to the Rules of the Supreme Court", "1980-04-14"],
  ] },
  446: { leaves: 995, from: 931, entries: [
    [933, 937, 997, "Amendments to the Federal Rules of Civil Procedure", "1980-04-29"],
  ] },
};

function headerDocket(s: string) {
  const match = s.match(/\bNos?\.\s*(\d{1,5}(?:\s*[-–—]\s*\d{1,6}|[A-Z]\d{1,5}|,\s*(?:Orig|Misc)\.?)?)(?=[.,\s*])/i);
  return asDocket(match?.[1]);
}

// OCR may turn an old citation in the text into a heading. Leave dates
// outside the years covered by this report in the source text only.
function reportDate(file: Source, value?: string) {
  if (!value) return;
  const years = file.term.match(/\d{4}/g)!.map(Number);
  const year = Number(value.slice(0, 4));
  if (year >= years[0] && year <= years.at(-1)! + 1) return value;
}

function fieldsFor(file: Source, mark: Marker, body: string): Fields {
  if (mark.item) return caseFields(mark.item);
  const volume = file.volume!;
  const head = plain(body.slice(0, 1400));
  const delivered = byline(file, plain(body.slice(0, 16000)));
  const decision = head.match(/\bDecided\s+([a-z. ]+\d{1,2},?\s*\d{4})/i)?.[1];
  const term = head.slice(0, 250).match(/\bTERM,?\s+(\d{4})\b/)?.[1];
  const years = file.term.match(/\d{4}/g) ?? [];
  return {
    parties: mark.parties, citation: cite(volume, mark.number),
    ...(term && years[0] && term >= years[0] && term <= years.at(-1)! ? { term } : {}),
    // Check apparent year-only defaults against the Court's printed date
    // (Perry v. Leeke, 488 U.S. 272, was decided January 10).
    date: (mark.date?.endsWith("-01-01") ? undefined : reportDate(file, mark.date)) ??
      reportDate(file, decision && isoDate(decision)),
    docket: volume >= 90 ? headerDocket(head) : undefined,
    type: /\bPer Curiam[.:]/i.test(head) ? "Per curiam opinion" : "Reported decision",
    author: delivered,
  };
}

function endMatter(page: string) {
  return /^(?:INDEX\b|APPENDIX\b|TABLE OF (?:CASES|STATUTES)|AMENDMENTS TO (?:THE )?(?:RULES|FEDERAL)|RULES OF (?:THE SUPREME COURT|CIVIL|CRIMINAL|APPELLATE|BANKRUPTCY)|LETTER OF TRANSMITTAL|STATEMENT SHOWING THE NUMBER|REVISIONS TO RULES)/.test(plain(page.slice(0, 160)).replace(/^\d+ /, ""));
}

const printedDocket = /^N\s*[o0]s?\s*\.\s*((?:[A-Z]-?)?\d{1,5}(?:\s*[-–—]\s*\d{1,5}|[A-Z]\d{1,5}|,\s*(?:Orig|Misc|Mise))?(?:\s*\(\d+[-–A-Z]\d+\))?)\.(?:\s|$)/i;
const orderSection = /^(?:ORDERS(?: FOR| FROM| OF|$| \d)|MEMORANDUM (?:DECISIONS|CASES)|CASES DISPOSED OF|MISCELLANEOUS ORDERS|PER CURIAM DECISIONS)|(?:OPINIONS|DECISIONS) PER CURIAM|DECISIONS ON PETITIONS FOR WRITS OF CERTIORARI/;

function ordersStart(pages: string[], from: number) {
  return pages.findIndex((page, i) => {
    if (i < from) return false;
    const head = plain(page.slice(0, 200)).replace(/^\d+ /, "");
    return orderSection.test(head) || /^Reporter['’]s Note.*(?:next page|orders)/i.test(head)
      || page.split("\n").filter(l => printedDocket.test(l.trim())).length >= 4;
  });
}

function caption(s: string) {
  const text = plain(clean(s.slice(0, 520))).replace(printedDocket, "");
  const name = text.split(/(?:\.\s+|;\s+)(?=C\. ?A\.|District Court|United States Court|U\. ?S\. (?:Dist|Sup)|Sup(?:reme)?\.? C|Court of|Ct\.|App\.|Cir\.|On (?:petition|appeal|motion)|Certiorari|Per Curiam|Report(?:ed)? below|Motion|Petition|Application|Appeal|(?:In )?Error to|Writ of|Justice |Order |Judgment|Mandamus|In forma|The |Solicitor|Attorney|No\.|[A-Za-z]+ \d+, *\d{4})/i)[0];
  const title = plain(name.replace(/\s+\./g, ".").replace(/\bv\s+\./gi, "v.").replace(/[;.]+$/, ""));
  return title && title.length < 205 && /\p{L}{2}/u.test(title) ? title : undefined;
}

function reportedOrders(file: Source, pages: string[], numbers: (number | undefined)[], start: number, end: number) {
  const records: Entry[] = [];
  const note = plain(pages[start].slice(0, 500));
  const firstPage = note.match(/(?:purposely numbered|begin with page) (\d+)/i)?.[1] ??
    plain(pages[0]).match(/PRELIMINARY PRINT[–—-]ORDERS .+? Pages (\d+)/i)?.[1];
  if (/^Reporter['’]s Note/i.test(note)) {
    start++;
    while (start < end && !/\p{L}{3}/u.test(pages[start])) start++;
  }
  let date: string | undefined;
  let docket: string | undefined;
  let page = start;
  let pending: string[] = [];
  function flush() {
    const body = pending.join("\n").trim();
    pending = [];
    if (!body || !/\p{L}{3}/u.test(body)) return;
    const n = firstPage ? +firstPage + page - start : numbers[page];
    const citation = n && n > 0 ? cite(file.volume!, n) : undefined;
    const lines = body.split("\n");
    const row = lines.slice(Math.max(0, lines.findIndex(l => printedDocket.test(l)))).join("\n");
    const parties = docket && caption(row);
    const head = plain(row.slice(0, 650));
    const inline = file.volume! <= 340 && head.match(/\b(?:January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, *\d{4}/i);
    const decided = head.match(/\bDecided\s+([a-z. ]+\d{1,2},?\s*\d{4})/i);
    const issued = reportDate(file, decided?.[1] && isoDate(decided[1])) ??
      (inline ? reportDate(file, isoDate(inline[0])) : undefined) ?? date;
    const type = /\bPer Curiam[.:]/i.test(body.slice(0, 550)) ? "Per curiam opinion" : "Reported order";
    const title = parties || (docket ? "Supreme Court order in No. " + docket : "Supreme Court orders") +
      " — " + (citation ?? "Volume " + file.volume + ", PDF page " + (page + 1));
    const fields = { type, docket, citation, date: issued, parties, page: String(page + 1), edition: file.type, list: file.url };
    const description = [type, docket && "No. " + docket, citation, issued ?? file.term + " Term"].filter(Boolean).join(" · ");
    const [first, ...other] = opinion(file, { ...fields, parties: title }, body, page + 1);
    if (first) records.push({ ...first, title, fields, nativeTitle: !!parties, description });
    records.push(...other);
  }
  for (let i = start; i < end; i++) {
    const lines = clean(pages[i]).split("\n");
    if (!docket) page = i;
    for (const line of lines) {
      const when = line.match(/^[A-Za-z]{3,9}\.?\s+\d{1,2},\s*\d{4}[.*]?$/);
      const match = line.match(printedDocket);
      if (when && isoDate(line) && isoDate(line) !== date) {
        if (docket) flush();
        date = reportDate(file, isoDate(line));
        page = i;
        docket = undefined;
      }
      if (match) {
        if (docket || pending.join(" ").length > 450) flush();
        docket = asDocket(match[1]);
        page = i;
      }
      pending.push(line);
    }
    if (docket) pending.push("\f");
    else flush();
  }
  flush();
  return records;
}

function linkOrderOpinions(file: Source, pages: string[], records: Entry[]) {
  const claimed = new Set<Entry>();
  for (const item of file.cases.filter(isOrder)) {
    const page = item.page!;
    if (!pages[page - 1]?.trim()) throw new Error("Missing order opinion " + file.url + "#page=" + page);
    const data = caseFields(item);
    const existing = records.find(e => !claimed.has(e) && e.fields.author === data.author &&
      e.fields.docket?.split(" (")[0] === item.docket && Math.abs(Number(e.fields.page) - page) <= 1 && e.fields.opinion);
    if (existing) {
      claimed.add(existing);
      existing.fields = { ...existing.fields, ...data, type: existing.fields.type, series: "Opinions relating to orders" };
      existing.title = item.parties + " — " + existing.fields.type!.toLowerCase() + " by Justice " + data.author;
      existing.description = [item.citation, "No. " + item.docket, item.date].join(" · ");
      continue;
    }
    // Statements and writings without a conventional Justice byline are also
    // explicitly listed. Use the Court's starting page and preserve continuations.
    let to = page;
    const part = [pages[page - 1]];
    while (to < pages.length) {
      const next = pages[to++];
      if (endMatter(next)) break;
      const lines = next.split("\n");
      const stop = lines.findIndex(l => printedDocket.test(l.trim()));
      part.push(lines.slice(0, stop < 0 ? undefined : stop).join("\n"));
      if (stop >= 0) break;
    }
    const text = part.join("\f");
    records.push(...opinion(file, { ...data, page: String(page), edition: file.type }, text, page));
  }
}

export function reportEntries(file: Source, pages: string[], guide: string[], xml?: string, related: Case[] = []) {
  const v = file.volume!;
  // Some born-digital volumes repeat typesetter job codes above every page.
  pages = pages.map(p => ligatures(p).replace(/^\s*\d{3}\S+\s+\d\d-\d\d-\d\d\s+[\d:]+[^\n]*\n/, ""));
  const numbers = pagination(pages, v <= 107);
  const listed = file.cases.filter(item => !isOrder(item));
  const range = plain(pages[0]).match(/Pages (\d+)[–-](\d+);/);
  if (range) listed.push(...related.filter(c => numberOf(c) >= +range[1] && numberOf(c) <= +range[2]));
  const marks = v <= 107 ? earlyCases(guide, v) : xml ? catalogCases(xml, v) :
    listed.map(item => ({ number: numberOf(item), parties: item.parties, item }));
  // A volume spanning terms can repeat this heading hundreds of pages
  // later. Check the printed folio before using it to locate page one.
  const opening = pages.findIndex((p, i) => (v <= 107 || Math.abs((numbers[i] ?? 1) - 1) < 5) &&
    /^(?:[OC]ASES (?:AD\.?JUDGED|DETERMINED|ARGUED)|THE DECISIONS OF THE SUPREME COURT)/.test(plain(p.slice(0, 150))));
  const first = opening >= 0 && v < 586 ? opening : undefined;
  // Individual Justices' opinions in the bound volumes can start at 1201
  // or 1301 after the orders, sometimes with only a single numbered page.
  const separate = (m: Marker) => !!xml && v >= 396 && m.number >= 1200;
  const chamberCases = marks.filter(separate);
  // Some Wheaton volumes start numbering at one a second time in a
  // separately paginated appendix. Keep those folios out of the lookup.
  const appendix = v <= 107 ? pages.findIndex((p, i) => i > pages.length / 2 &&
    /^(?:\*?\d+ )?(?:APPENDIX|INDEX)\b/.test(plain(p.slice(0, 130)))) : -1;
  const starts = locate(marks.filter(x => !separate(x)), appendix < 0 ? pages : pages.slice(0, appendix), numbers, first);
  const last = starts.at(-1)?.position ?? 0;
  const ordersOnly = /_Ord\.pdf$/i.test(file.url);
  const orders = ordersOnly ? 2 : ordersStart(pages, last + 1);
  let chambers = pages.findIndex((p, i) => i > last &&
    /^(?:OPINIONS? OF (?:AN )?INDIVIDUAL JUSTICES? IN CHAMBERS|IN[- ]CHAMBERS OPINIONS?)/i.test(plain(p.slice(0, 210))));
  if (chambers < 0 && chamberCases.length) {
    const initial = chamberCases[0].number;
    chambers = numbers.findIndex((n, i) => i > last && n === initial);
    if (chambers < 0) {
      chambers = pages.findIndex((p, i) => i > last &&
        /\bIN[- ]CHAMBERS\b/i.test(plain(p.slice(0, 120))) && !/Table of/i.test(p.slice(0, 120)));
    }
    if (chambers < 0) throw new Error("Unlocated in-chambers section in " + v);
  }
  // Dallas also reported state and lower court cases in these volumes.
  const back = pages.findIndex((p, i) => i > Math.max(last, orders) && (endMatter(p) ||
    (v <= 4 && /(?:SUPREME COURT OF PENNSYLVANIA|HIGH COURT OF ERRORS AND APPEALS OF PENNSYLVANIA)/.test(plain(p.slice(0, 150)))) ||
    i === chambers));
  // In these scans a rulemaking section intervenes between orders and the
  // index or in-chambers cases. Its first page can have no legible heading.
  const supplement = supplements[v];
  // 307 U.S. 661 reproduces argument summaries for Hague (p. 496).
  const end = supplement ? supplement.from - 1 : v === 307 ? 726 : back < 0 ? pages.length : back;
  const limit = orders < 0 ? end : orders;
  const entries: Entry[] = [];
  if (v === 2) {
    const initial = pages.findIndex(p => /FEBRUARY TERM, 1790/i.test(plain(p.slice(0, 180))));
    const next = starts[0].position;
    const boundary = pages[next].search(/\*401\]\s*\*AUGUST TERM, 1791/i);
    if (initial < 0 || initial >= next || boundary < 0) throw new Error("Missing first term");
    const openingText = [...pages.slice(initial, next), pages[next].slice(0, boundary)].join("\f");
    pages[next] = pages[next].slice(boundary);
    entries.push({ title: "Opening of the Supreme Court’s first term",
      description: "Proceedings and rules for admission to practice, February 1790 through February 1791.",
      fragment: "page=" + (initial + 1), fields: { type: "Reported orders", term: "1790–1791",
        page: String(initial + 1), edition: file.type }, text: openingText });
  }
  const groups = [...Map.groupBy(starts, x => x.position)];
  for (const [i, [from, group]] of groups.entries()) {
    const to = groups[i + 1]?.[0] ?? limit;
    const body = pages.slice(from, to).join("\f");
    const [first] = group;
    // Some terms have a second run of docket entries between sets of
    // signed cases. GPO assigns a page reference to each category.
    const heading = first.marker.parties;
    if ((v === 154 && heading === "Summary Statement") || (v === 320 && heading === "Statement")) continue;
    if (heading === "Cases Not Otherwise Reported" || (v === 358 && heading === "Orders") ||
        (v === 320 && heading.startsWith("Decisions "))) {
      const items = reportedOrders(file, pages, numbers, from, to);
      if (!items.length) throw new Error("Missing docket section " + v + " " + from);
      entries.push(...items);
      continue;
    }
    const fields = fieldsFor(file, first.marker, body);
    if (group.length > 1) {
      fields.parties = group.map(x => x.marker.parties).join(" · ");
      fields.citation = [...new Set(group.map(x => cite(v, x.marker.number)))].join(" · ");
      fields.date = [...new Set(group.map(x => reportDate(file, x.marker.date)).filter(Boolean))].join(" · ") || undefined;
      fields.type = "Decisions sharing a page";
      fields.docket = undefined;
      fields.author = undefined;
    }
    fields.page = String(from + 1);
    fields.edition = file.type;
    entries.push(...opinion(file, fields, body, from + 1, first.marker.item?.holding));
  }
  if (orders >= 0) {
    const items = reportedOrders(file, pages, numbers, orders, end);
    if (v === 580 && !items.some(e => e.fields.docket === "15-1493" && e.fields.date === "2016-10-03")) {
      throw new Error("Missing 2016 opening orders");
    }
    linkOrderOpinions(file, pages, items);
    entries.push(...items);
  } else if (file.cases.some(isOrder)) {
    throw new Error("Missing orders in " + file.url);
  }
  if (supplement) {
    if (pages.length !== supplement.leaves || orders < 0 || orders >= end) throw new Error("Check rule pages " + v);
    for (const [start, stop, number, title, date, author] of supplement.entries) {
      const type = author ? "Statement" : "Rulemaking order";
      const citation = cite(v, number);
      const text = pages.slice(start - 1, stop).join("\f");
      const writing = v === 446 ? { author: "Powell", type: "Dissent", at: text.search(/Mr\s*\.\s+Justice\s+Powell/i) } :
        v === 346 && number === 945 ? { author: "Black", type: "Statement", at: text.search(/M[rU]\.\s+Justice\s+Black/i) } : undefined;
      if (writing && writing.at < 0) throw new Error("Missing " + writing.author + " writing at " + citation);
      entries.push({ title, fragment: "page=" + start,
        fields: { type, author, citation, date: date || undefined, page: String(start), edition: file.type },
        description: [author ? "Justice " + author : type, citation, date].filter(Boolean).join(" · "),
        text: text.slice(0, writing?.at) });
      if (writing) {
        const page = start + text.slice(0, writing.at).split("\f").length - 1;
        entries.push({ title: title + " — " + writing.type.toLowerCase() + " by Justice " + writing.author,
          fragment: "page=" + page, text: text.slice(writing.at),
          fields: { type: writing.type, author: writing.author, citation, date, page: String(page),
            edition: file.type, opinion: file.url + "#page=" + start },
          description: "Separate writing on a rulemaking order · " + citation + " · " + date });
      }
    }
  }
  if (chambers >= 0) {
    const index = pages.findIndex((p, i) => i > chambers && endMatter(p));
    const stop = index < 0 ? pages.length : index;
    if (!chamberCases.length) chamberCases.push({ parties: "In-chambers opinions, volume " + v, number: 0 });
    const offset = chamberCases[0].number;
    for (const [i, mark] of chamberCases.entries()) {
      const from = chambers + mark.number - offset;
      const to = chamberCases[i + 1] ? chambers + chamberCases[i + 1].number - offset : stop;
      const body = pages.slice(from, to).join("\f");
      const fields = fieldsFor(file, mark, body);
      if (!mark.number) fields.citation = undefined;
      entries.push(...opinion(file, { ...fields, type: "In-chambers opinion",
        page: String(from + 1), edition: file.type }, body, from + 1));
    }
  }
  console.error(JSON.stringify({ volume: v, markers: marks.length, matched: starts.length + marks.filter(separate).length,
    groups: groups.length, first: starts[0]?.position, last, orders, chambers, end, listed: file.cases.length }));
  return uniquePages(entries);
}
