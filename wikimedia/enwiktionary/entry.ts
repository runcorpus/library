import { decodeHTML } from "entities";

const tags: Record<string, string> = {
  futr: "future", impf: "imperfect", indc: "indicative", impr: "imperative", phis: "past historic",
  indef: "indefinite", def: "definite", cond: "conditional", perf: "perfect", ptcp: "participle",
  "1s": "first-person singular", "2s": "second-person singular", "3s": "third-person singular",
  "1p": "first-person plural", "2p": "second-person plural", "3p": "third-person plural",
  s: "singular", p: "plural", sg: "singular", pl: "plural", spast: "simple past",
  past: "past", pres: "present", part: "participle", ind: "indicative", imp: "imperative",
  "1": "first-person", "2": "second-person", "3": "third-person", fut: "future",
  m: "masculine", f: "feminine", n: "neuter", nom: "nominative", acc: "accusative",
  gen: "genitive", dat: "dative", loc: "locative", ins: "instrumental", voc: "vocative",
  inf: "infinitive", subj: "subjunctive", act: "active", pass: "passive", ";": "or",
};

// Interpret common templates without running wiki code. Keep unfamiliar form
// names and arguments so language-specific morphology remains inspectable.
function template(_: string, inside: string) {
  const [name, ...args] = inside.split("|").map(part => part.trim());
  const values = args.filter(v => !/^[\w-]+=/.test(v));
  const [lang, word, alt, gloss] = values;
  const meaning = args.find(v => /^(?:t|gloss)=/.test(v))?.split("=")[1] || gloss;
  const suffix = meaning ? " (“" + meaning + "”)" : "";
  if (/^(?:zh-see|ja-see|ko-see|vi-see)$/.test(name)) return "See " + values.join(", ");
  if (/^(?:alt sp|alt form|syn of|init of)$/.test(name)) {
    const relation = { "alt sp": "alternative spelling", "alt form": "alternative form", "syn of": "synonym", "init of": "initialism" }[name];
    return relation + " of " + (word || lang) + suffix;
  }
  if (/^[a-z-]+-verb form of$/.test(name)) return "verb form of " + values.join(" ");
  if (/^(?:l|m|mention|link|term|lang|m\+|l\+|cog|ncog)$/.test(name)) {
    return (alt || word || lang || "") + suffix;
  }
  if (/^(?:inh|bor|der|uder|inherited|borrowed|derived|learned borrowing|lbor|sl|calque)$/.test(name)) {
    const definition = args.find(v => v.startsWith("t="))?.slice(2) || values[4];
    return [word, alt || gloss, definition && " (“" + definition + "”)"].filter(Boolean).join(" ");
  }
  if (/^(?:lb|label|tlb|context)$/.test(name)) return "(" + values.slice(1).filter(v => v !== "_").join(", ") + ")";
  if (/^(?:q|qualifier|gloss|gl|ng|n-g|non-gloss definition|ngd|w|wikipedia|langname|sense)$/.test(name)) {
    return values.at(-1) ?? "";
  }
  if (/^(?:inflection of|infl of|verb form of|noun form of|adj form of)$/.test(name) && word) {
    const forms = values.slice(3).map(v => v.split("//").map(t => tags[t] ?? t).join("/")).join(" ");
    return (forms || name.slice(0, -3)) + " of " + word + (alt ? " (" + alt + ")" : "");
  }
  if (/ of$/.test(name) && word && !/^[a-z]+-/.test(name)) return [name, ...values.slice(1)].join(" ");
  if (name === "head") return values.slice(1).filter(Boolean).join(" ");
  if (/^(?:rf\w*|senseid|sid|defdate|def-date|cat|cln|topics|C|wp|also|audio|reflist|was [fw]*otd)$/.test(name)) return "";
  if (/^(?:alt|alternative forms|syn|synonyms|ant|IPA)$/.test(name)) return values.slice(1).filter(Boolean).join(", ");
  return [name, ...args.filter(v => v && !/^(?:nocat|sort|id|sc|lang|url|tree)=/.test(v))].join(" ");
}

function plain(raw: string) {
  let text = raw.replace(/\[\[(?:File|Image|Category):[^\n]*?\]\]/gi, "")
    .replace(/\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g, (_, target, label) => label || target.split("#")[0])
    .replace(/\[https?:\/\/[^\s\]]+\s*([^\]]*)\]/g, "$1")
    .replace(/https?:\/\/\S+|'{2,5}/g, "");
  for (let i = 0; i < 12 && text.includes("{{"); i++) {
    const next = text.replace(/\{\{([^{}]*)\}\}/g, template);
    if (next === text) break;
    text = next;
  }
  return decodeHTML(text).replace(/<\/?[a-zA-Z][^<>]*>|\[\[|\]\]|\{\{|\}\}/g, "")
    .replace(/\s+/g, " ").trim();
}

function preview(value: string) {
  const points = Array.from(value);
  if (points.length <= 255) return value;
  const cut = points.slice(0, 254).join("");
  return (cut.replace(/\s+\S*$/, "") || cut).trimEnd() + "…";
}

function comparable(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[\p{P}\s]+/gu, " ").trim();
}

const skipHeading = /^(?:References|Further reading|External links|Translations|Descendants|Anagrams|Derived terms|Related terms|See also|Quotations|Statistics|Trivia|Synonyms|Antonyms|Hyponyms|Hypernyms|Coordinate terms|Pronunciation|Bibliography)\b/i;
const notPos = /^(?:Etymology|Usage notes|Declension|Conjugation|Alternative|Inflection|Mutation|Quotations|Derived|Related|Pronunciation|Notes|Reconstruction|Compounds|Readings|Romanization notes)\b/i;

function extract(source: string) {
  const lines: string[] = [];
  const parts = new Set<string>(), topics = new Set<string>();
  let heading = "", skip = false, first = "", count = 0;
  // A template parameter such as <ref:...> is not an HTML reference.
  // Strip citations only inside the current language section.
  const prose = source.replace(/<ref(?=[\s/>])[^>]*?\/>|<ref(?=[\s>])[^>]*>[\s\S]*?<\/ref\s*>/gi, "");
  for (const raw of prose.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^={3,}\s*([^=]+?)\s*={3,}$/.exec(line);
    if (match) {
      heading = plain(match[1]);
      skip = skipHeading.test(heading);
      if (!skip && heading) { lines.push(heading); topics.add(heading); }
      continue;
    }
    // Some entries have a headword template instead of a numbered gloss.
    const form = /^\{\{(?:pl|szl|zlw-opl|rsk)-head\|([^|{}]+) form\|([^|{}]+)(?:\||\}\})/.exec(line);
    if (form && !skip) {
      const meaning = form[1] + " form of " + plain(form[2]);
      first ||= meaning;
      if (heading) parts.add(heading);
      lines.push("• " + meaning);
      count++;
      continue;
    }
    const sense = /^(#+)(?![#*:])\s*(.*)/.exec(line);
    if (sense) {
      const meaning = plain(sense[2]);
      if (!meaning) continue;
      if (heading && !notPos.test(heading)) parts.add(heading);
      first ||= meaning;
      lines.push("  ".repeat(sense[1].length - 1) + "• " + meaning);
      count++;
    } else if (!skip && !/^(?:#|\||----|\[\[(?:File|Category):|\{\{(?:quote-|cite-|R:|multiple images|col\d*\||audio\|))/.test(line)) {
      const text = plain(line.replace(/^[*:]+\s*/, ""));
      if (text && !/^[a-z-]+-(?:noun|verb|adj|adv|proper noun)$/.test(text)) lines.push(text);
    }
  }
  return { lines, first, count, topics: [...topics], parts: [...parts] };
}

export type Page = { title: string; page: number; revision: number; text: string };

// Pages without headings sometimes contain only a deletion request or
// soft redirect. Retain genuine definitions even under a maintenance banner.
export function noticeOnly(data: string) {
  return !data || /^(?:d|db|delete|move|soft redirect|• redirect|reconstructed$)(?:\s|$)/i.test(data)
    && !/^• (?!redirect\b)/im.test(data);
}

export const root = "https://en.wiktionary.org/wiki/";
export function key(title: string) {
  return encodeURIComponent(title.replaceAll(" ", "_")).replaceAll("%2F", "/").replaceAll("%3A", ":");
}

export function* entries({ title, page, revision, text }: Page) {
  const base = root + key(title);
  const clean = text.replace(/<!--[\s\S]*?-->/g, "");
  const headings = [...clean.matchAll(/^==[ \t]*([^=\n]+?)[ \t]*==[ \t]*$/gm)];
  const seen = new Map<string, number>();
  for (let i = 0; i < Math.max(1, headings.length); i++) {
    const match = headings[i];
    const language = match ? plain(match[1]) : "";
    const source = clean.slice(match ? match.index + match[0].length : 0, headings[i + 1]?.index);
    const anchor = language.replaceAll(" ", "_");
    const occurrence = (seen.get(anchor) ?? 0) + 1;
    seen.set(anchor, occurrence);
    const url = base + (anchor ? "#" + encodeURIComponent(anchor) + (occurrence > 1 ? "_" + occurrence : "") : "");
    const { lines, first, parts, topics, count } = extract(source);
    const data = lines.join("\n") || plain(source);
    if (!match && noticeOnly(data)) return;
    const type = parts.length ? parts.join(", ") : "Dictionary entry";
    const label = language || "Wiktionary";
    const term = title.replace(/^(?:Appendix|Reconstruction):[^/]+\//, "");
    const name = preview((term.trim() || title) + " (" + label + ")");
    const link = lines.find(line => line.startsWith("See "));
    const fallback = link || (topics.length ? "Entry sections include " + topics.join(", ")
      : label + " entry with a link to the original Wiktionary page.");
    const summary = first ? type + " — " + first : !match ? "Dictionary entry — " + data : fallback;
    const description = preview(summary.replace(/<[^<>]*>|\[\[|\{\{|&(?:amp|lt|gt|nbsp|quot|#\d+);/gi, " ").replace(/\s+/g, " ").trim());
    if (!name.trim() || !description || comparable(name) === comparable(description) ||
        [name, description].some(v => /\[\[|\{\{|<\/?[a-z]+(?:\s[^<>]*)?>|&(?:amp|lt|gt|nbsp|quot|#\d+);/i.test(v) || Array.from(v).length > 255)) {
      throw new Error("Invalid entry metadata at " + url + ": " + JSON.stringify({ name, description }));
    }
    const meta = { title: name, description, page, revision };
    yield { url, meta, ...(data && { body: { filetype: "txt", data_type: "text/plain", data } }), count, language };
  }
}
