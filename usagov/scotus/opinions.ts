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
const roster: [string, number, number?][] = [
  ["Alito", 2006], ["Baldwin", 1830, 1844], ["Barbour", 1836, 1841], ["Barrett", 2020], ["Black", 1937, 1971],
  ["Blackmun", 1970, 1994], ["Blair", 1790, 1795], ["Blatchford", 1882, 1893], ["Bradley", 1870, 1892],
  ["Brandeis", 1916, 1939], ["Brennan", 1956, 1990], ["Brewer", 1890, 1910], ["Breyer", 1994, 2022],
  ["Brown", 1891, 1906], ["Burger", 1969, 1986], ["Burton", 1945, 1958], ["Butler", 1923, 1939],
  ["Byrnes", 1941, 1942], ["Campbell", 1853, 1861], ["Cardozo", 1932, 1938], ["Catron", 1837, 1865],
  ["Chase", 1796, 1811], ["Chase", 1864, 1873], ["Clark", 1949, 1967], ["Clarke", 1916, 1922],
  ["Clifford", 1858, 1881], ["Curtis", 1851, 1857], ["Cushing", 1790, 1810], ["Daniel", 1842, 1860],
  ["Davis", 1862, 1877], ["Day", 1903, 1922], ["Douglas", 1939, 1975], ["Duvall", 1811, 1835],
  ["Ellsworth", 1796, 1800], ["Field", 1863, 1897], ["Fortas", 1965, 1969], ["Frankfurter", 1939, 1962],
  ["Fuller", 1888, 1910], ["Ginsburg", 1993, 2020], ["Goldberg", 1962, 1965], ["Gorsuch", 2017],
  ["Gray", 1882, 1902], ["Grier", 1846, 1870], ["Harlan", 1877, 1911], ["Harlan", 1955, 1971],
  ["Holmes", 1902, 1932], ["Hughes", 1910, 1916], ["Hughes", 1930, 1941], ["Hunt", 1873, 1882],
  ["Iredell", 1790, 1799], ["Jackson", 1893, 1895], ["Jackson", 1941, 1954], ["Jackson", 2022],
  ["Jay", 1789, 1795], ["Johnson", 1791, 1793], ["Johnson", 1804, 1834], ["Kagan", 2010], ["Kavanaugh", 2018],
  ["Kennedy", 1988, 2018], ["Lamar", 1888, 1893], ["Lamar", 1911, 1916], ["Livingston", 1807, 1823],
  ["Lurton", 1910, 1914], ["Marshall", 1801, 1835], ["Marshall", 1967, 1991], ["Matthews", 1881, 1889],
  ["McKenna", 1898, 1925], ["McKinley", 1838, 1852], ["McLean", 1829, 1861], ["McReynolds", 1914, 1941],
  ["Miller", 1862, 1890], ["Minton", 1949, 1956], ["Moody", 1906, 1910], ["Moore", 1800, 1804],
  ["Murphy", 1940, 1949], ["Nelson", 1845, 1872], ["O'Connor", 1981, 2006], ["Paterson", 1793, 1806],
  ["Peckham", 1896, 1909], ["Pitney", 1912, 1922], ["Powell", 1972, 1987], ["Reed", 1938, 1957],
  ["Rehnquist", 1972, 1986], ["Rehnquist", 1986, 2005], ["Roberts", 1930, 1945], ["Roberts", 2005],
  ["Rutledge", 1790, 1791], ["Rutledge", 1795, 1795], ["Rutledge", 1943, 1949], ["Sanford", 1923, 1930],
  ["Scalia", 1986, 2016], ["Shiras", 1892, 1903], ["Sotomayor", 2009], ["Souter", 1990, 2009],
  ["Stevens", 1975, 2010], ["Stewart", 1958, 1981], ["Stone", 1925, 1941], ["Stone", 1941, 1946],
  ["Story", 1812, 1845], ["Strong", 1870, 1880], ["Sutherland", 1922, 1938], ["Swayne", 1862, 1881],
  ["Taft", 1921, 1930], ["Taney", 1836, 1864], ["Thomas", 1991], ["Thompson", 1823, 1843], ["Todd", 1807, 1826],
  ["Trimble", 1826, 1828], ["Van Devanter", 1911, 1937], ["Vinson", 1946, 1953], ["Waite", 1874, 1888],
  ["Warren", 1953, 1969], ["Washington", 1798, 1829], ["Wayne", 1835, 1867], ["White", 1894, 1910],
  ["White", 1910, 1921], ["White", 1962, 1993], ["Whittaker", 1957, 1962], ["Wilson", 1789, 1798],
  ["Woodbury", 1845, 1851], ["Woods", 1881, 1887],
];
const surnames = new Map(roster.map(([name]) => [name.toLowerCase().replaceAll(" ", ""), name]));

// Historical quotations can begin at the left margin like a genuine
// separate opinion. Check the service years of each named Justice.
function served(file: Source, authors: string) {
  const years = file.term.match(/\d{4}/g)!.map(Number);
  return authors.split(" and ").every(author => roster.some(([name, start, end]) =>
    name === author && start <= years.at(-1)! + 1 && (!end || end >= years[0])));
}

function names(s: string) {
  const found = s.split(/\s+and\s+(?:the )?(?:Chief )?Justice\s+/i)
    .map(name => surnames.get(name.toLowerCase().replaceAll("’", "'").replace(/\s+/g, "")));
  return found.every(Boolean) ? found.join(" and ") : undefined;
}

export function byline(file: Source, text: string) {
  const name = text.match(/(?:Mr\s*\.\s+)?(?:Chief )?Jus\s*t\s*[ir]\s*ce\s+([a-z'’]+(?: [a-z'’]+){0,3})\s+(?:delivered|announced)/i)?.[1];
  const author = name && names(name);
  if (author && served(file, author)) return author;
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
function writings(file: Source, text: string) {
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
    if (!author || !served(file, author)) continue;
    const page = text.lastIndexOf("\f", match.index) + 1;
    const preamble = text.slice(page, match.index);
    const index = page > end && preamble.length < 1400 &&
      /SUPREME COURT OF THE UNITED STATES/.test(preamble) ? page : match.index;
    starts.push({ index, type, author });
    end = match.index + sentence.length;
  }
  for (const m of text.matchAll(/^Statement of (?:the )?(?:Chief )?Justice ([a-z'’]+)\b/gim)) {
    const author = names(m[1]);
    if (author && served(file, author)) starts.push({ index: m.index, type: "Statement", author });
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
  const parts = writings(file, body);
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
