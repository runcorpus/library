import { clean, type Entry, type Fields } from "./documents";
import { plain, type Case, type Source } from "./source";

// The typesetter uses private-use characters for two common ligatures.
export const ligatures = (s: string) => s.replaceAll("\ue405", "fi").replaceAll("\ue406", "fl");

const authors: Record<string, string> = {
  A: "Alito", AB: "Barrett", AK: "Kennedy", B: "Breyer", BK: "Kavanaugh", EK: "Kagan",
  G: "Ginsburg", KJ: "Jackson", NG: "Gorsuch", R: "Roberts", SS: "Sotomayor", T: "Thomas",
};

export function role(s: string) {
  const dissent = /\bdissent(?:ing)?\b/i.test(s);
  if (/\bconcurr(?:ing|ence)\b/i.test(s)) return dissent ? "Concurrence and dissent" : "Concurrence";
  if (dissent) return "Dissent";
  if (/\bstatement of\b/i.test(s)) return "Statement";
}

// Reject OCR fragments and references like "Justice X in his dissent".
// Preserve the text of uncertain bylines in the enclosing opinion.
// https://www.supremecourt.gov/about/members_text.aspx
const roster = [
  "Alito Baldwin Barbour Barrett Black Blackmun Blair Blatchford Bradley Brandeis Brennan Brewer Breyer Brown",
  "Burger Burton Butler Byrnes Campbell Cardozo Catron Chase Clark Clarke Clifford Curtis Cushing Daniel Davis",
  "Day Douglas Duvall Ellsworth Field Fortas Frankfurter Fuller Ginsburg Goldberg Gorsuch Gray Grier Harlan",
  "Holmes Hughes Hunt Iredell Jackson Jay Johnson Kagan Kavanaugh Kennedy Lamar Livingston Lurton Marshall",
  "Matthews McKenna McKinley McLean McReynolds Miller Minton Moody Moore Murphy Nelson O'Connor Paterson",
  "Peckham Pitney Powell Reed Rehnquist Roberts Rutledge Sanford Scalia Shiras Sotomayor Souter Stevens",
  "Stewart Stone Story Strong Sutherland Swayne Taft Taney Thomas Thompson Todd Trimble Vinson Waite Warren",
  "Washington Wayne White Whittaker Wilson Woodbury Woods",
].join(" ").split(" ");
const surnames = new Map(roster.map(name => [name.toLowerCase(), name]));
surnames.set("vandevanter", "Van Devanter");

function names(s: string) {
  const found = s.split(/\s+and\s+(?:the )?(?:Chief )?Justice\s+/i)
    .map(name => surnames.get(name.toLowerCase().replaceAll("’", "'").replace(/\s+/g, "")));
  return found.every(Boolean) ? found.join(" and ") : undefined;
}

export function byline(text: string) {
  const name = text.match(/(?:Mr\s*\.\s+)?(?:Chief )?Jus\s*t\s*[ir]\s*ce\s+([a-z'’]+(?: [a-z'’]+){0,3})\s+(?:delivered|announced)/i)?.[1];
  if (name) return names(name);
}

export function caseFields(item: Case): Fields {
  const type = item.original ? "Revision" : item.author === "PC" ? "Per curiam opinion"
    : item.author === "D" ? "Decree" : item.type;
  return {
    type, date: item.date, parties: item.parties, docket: item.docket, citation: item.citation,
    author: authors[item.author], part: item.part, revised: item.revised, revisions: item.revisions,
    alternate: item.alternate, original: item.original,
  };
}

// Start at the Justice's own byline, never at a syllabus reference to another
// writing. Some separate writings begin midway down a paginated report page.
function writings(text: string) {
  const starts: { index: number; type: string; author: string }[] = [];
  const lead = /^(?:Mr\s*\.\s+)?(?:Chief +)?Jus\s*t\s*[ir]\s*ce\s+([a-z'’]+(?:\s+[a-z'’]+){0,3}?)\s*(?:,|(?=concurring|dissenting))/gim;
  let end = 0;
  for (const match of text.matchAll(lead)) {
    if (match.index < end) continue;
    const heading = plain(text.slice(match.index + match[0].length, match.index + 420)).replace(/Mr *\. /gi, "");
    if (!/^(?:(?:with whom|joined by|joined in|in which|whom|and Justice|with whom the)[^.;]{1,330}?,\s*)?(?:concurr|dissent)/i.test(heading)) continue;
    const sentence = heading.split(/[.;]/)[0];
    const type = role(sentence);
    if (!type) continue;
    const author = names(plain(match[1]));
    if (!author) continue;
    const page = text.lastIndexOf("\f", match.index) + 1;
    const preamble = text.slice(page, match.index);
    const index = page > end && preamble.length < 1400 &&
      /SUPREME COURT OF THE UNITED STATES/.test(preamble) ? page : match.index;
    starts.push({ index, type, author });
    end = match.index + sentence.length;
  }
  for (const m of text.matchAll(/^Statement of (?:the )?(?:Chief )?Justice ([a-z'’]+)\b/gim)) {
    const author = names(m[1]);
    if (author) starts.push({ index: m.index, type: "Statement", author });
  }
  return starts.sort((a, b) => a.index - b.index);
}

export function opinion(file: Source, fields: Fields, text: string, firstPage = 1, holding?: string): Entry[] {
  const title = fields.parties!;
  const printed = !!file.volume;
  const ref = [fields.citation, fields.docket && "No. " + fields.docket, fields.date].filter(Boolean).join(" · ");
  const body = clean(text.replace(/Page Proof Pending Publication/gi, ""));
  const lead = body.slice(0, 1100);
  const order = fields.type === "Opinion relating to an order";
  if (order) {
    fields.type = role(lead.split(/SUPREME COURT OF THE UNITED STATES/i)[0]) ??
      role(lead.match(/Justice \w+,[^.]{0,300}/i)?.[0] ?? "") ?? fields.type;
    fields.series = "Opinions relating to orders";
  }
  if (fields.type === "Revision") {
    return [{ title: title + " — revision of " + fields.revised, fields, text: body,
      description: "Comparison of changes to the opinion issued " + fields.date + " in No. " + fields.docket + "." }];
  }
  const parts = writings(body);
  // The first byline in a writing on an order can itself be the lead.
  if (order && parts.length && parts[0].index < 1100) {
    const first = parts.shift()!;
    fields.type = first.type;
    fields.author ??= first.author;
  }
  const result: Entry[] = [];
  const principal = body.slice(0, parts[0]?.index).trim();
  if (principal) result.push({
    fragment: printed ? "page=" + firstPage : undefined, fields, text: principal,
    title, nativeTitle: true, nativeDescription: !!holding,
    description: holding || [fields.type, fields.author && "Justice " + fields.author, ref].filter(Boolean).join(" · "),
  });
  for (const [i, part] of parts.entries()) {
    const { author, type, index } = part;
    const section = body.slice(index, parts[i + 1]?.index).trim();
    const page = firstPage + body.slice(0, index).split("\f").length - 1;
    result.push({
      title: title + " — " + type.toLowerCase() + " by Justice " + author,
      description: [ref, "Separate opinion of Justice " + author].filter(Boolean).join(" · "),
      fields: { ...fields, type, author, page: String(page),
        opinion: file.url + (printed ? "#page=" + firstPage : "") },
      fragment: "page=" + page, text: section,
    });
  }
  return result;
}

// PDF page anchors can coincide. Keep distinct, deterministic addresses at the
// shared page and retain the actual page number in the record.
export function uniquePages(entries: Entry[]) {
  const seen = new Map<string, number>();
  const parents = new Map<string, string>();
  for (const entry of entries) {
    const key = entry.fragment;
    if (!key) continue;
    const n = (seen.get(key) ?? 0) + 1;
    if (n > 1) entry.fragment = key + "&entry=" + n;
    seen.set(key, n);
    const link = entry.fields.opinion;
    if (link?.includes("#")) {
      const [url, page] = link.split("#");
      entry.fields.opinion = url + "#" + (parents.get(page) ?? page);
    } else if (!link) parents.set(key, entry.fragment!);
  }
  return entries;
}

export function opinionEntries(file: Source, pages: string[]) {
  if (file.cases.length !== 1) throw new Error("Ambiguous individual opinion " + file.url);
  const item = file.cases[0];
  const fields = caseFields(item);
  fields.edition = item.original ? "Revision comparison" : /PRELIMINARY PRINT/i.test(pages[0]) ? "Preliminary print" : "Slip opinion";
  return uniquePages(opinion(file, fields, ligatures(pages.join("\f")), 1, item.holding));
}
