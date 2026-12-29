import { plain, type Source } from "./source";

export type Fields = Record<string, string | undefined>;
export type Entry = {
  fragment?: string;
  title: string;
  description: string;
  fields: Fields;
  text: string;
  nativeTitle?: boolean;
  nativeDescription?: boolean;
};

export function clean(s: string) {
  return s.replaceAll("\ue405", "fi").replaceAll("\ue406", "fl")
    .replace(/\u00ad/g, "").replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n")
    .replace(/(\p{Ll})-\n(?=\p{Ll})/gu, "$1").replace(/\n{3,}/g, "\n\n").trim();
}

export const comparable = (s: string) =>
  plain(s.normalize("NFKC").toLowerCase().replace(/[^\p{N}\p{L}]+/gu, " "));

function preview(value: string) {
  const text = plain(value);
  const chars = Array.from(text);
  if (chars.length <= 255) return text;
  const boundary = chars.lastIndexOf(" ", 254);
  return chars.slice(0, boundary > 0 ? boundary : 254).join("") + "…";
}

export function document(file: Source, entry: Entry, modified?: string) {
  const url = file.url + (entry.fragment ? "#" + entry.fragment : "");
  const title = preview(entry.title);
  const description = preview(entry.description);
  if (!comparable(title) || !comparable(description) || comparable(title) === comparable(description) ||
      /<\/?[a-z][^>]*>/i.test(title + description) || !entry.text.trim()) {
    throw new Error("Invalid text at " + url + " " + JSON.stringify({ title, description }));
  }
  return {
    url,
    meta: { title, description, term: file.term, date: file.date, type: file.type,
      modified, ...entry.fields },
    body: { filetype: "txt", data_type: "text/plain", data: clean(entry.text) },
  };
}

// A list can dispose of several adjacent dockets with one paragraph. Keep the
// complete PDF as the parent, including attachments and undocketed business.
export function orderEntries(file: Source, pages: string[]): Entry[] {
  const text = pages.join("\n");
  if (file.type.startsWith("Rules of ")) {
    const order = pages.find(p => /\bORDERED\b/i.test(p) && /(?:SUPREME COURT|amend)/i.test(p));
    if (!order) console.error("Review rule order", file.url);
    return [{ title: file.type, nativeTitle: true, description: "Supreme Court order of " + file.date +
      " transmitting amendments to Congress.", fields: { type: "Rulemaking order" }, text: order ?? text }];
  }
  const volume = text.match(/ORDER LIST:\s*(\d+)\s*U\.\s*S\./i)?.[1];
  const single = plain(text.slice(0, 1800)).match(
    /^Supreme Court of the United States\s+Nos?\.\s*(\d+[-–A-Z]\d+|[0-9]+,\s*Orig\.)(?:\s*\([^)]*\))?\s+(.+?)\s+(?:ORDER|UPON CONSIDERATION)\b/i,
  );
  if (single) {
    const docket = single[1].replace("–", "-");
    const parties = single[2].replace(/\s+(?:Applicants?|Petitioners?) v\. /i, " v. ");
    return [{ title: parties, description: file.type + " · No. " + docket + " · " + file.date,
      fields: { docket, parties, volume }, text }];
  }
  const statement = plain(text.slice(0, 1500)).match(
    /\bStatement of (.+?) SUPREME COURT OF THE UNITED STATES (.+?) (?:ON (?:PETITION|APPLICATION|WRIT|APPEAL)|No\.)/i,
  );
  const number = plain(text.slice(0, 1500)).match(/\bNo\.\s*(\d+[-–A-Z]\d+)/);
  if (statement && number) {
    const [, author, parties] = statement;
    const docket = number[1].replace("–", "-");
    return [{ title: parties, nativeTitle: true,
      description: "Statement of " + author + " · No. " + docket + " · " + file.date,
      fields: { type: "Statement", docket, parties, author, series: file.type }, text }];
  }
  const rows: Entry[] = [];
  const ids = new Map<string, number>();
  let heading = "";
  let group: { docket: string; caption: string; page: number }[] = [];
  let content: string[] = [];
  function flush() {
    for (const { docket, caption, page } of group) {
      const key = "order-" + comparable(docket.split(" (")[0]).replaceAll(" ", "-");
      const n = (ids.get(key) ?? 0) + 1;
      ids.set(key, n);
      const context = heading || file.type;
      rows.push({
        fragment: key + (n > 1 ? "-" + n : ""),
        title: caption, nativeTitle: true,
        description: context + " · No. " + docket + " · " + file.date,
        fields: { type: "Order", docket, parties: caption, section: heading || undefined,
          list: file.url, page: String(page), volume },
        text: [heading, docket + "  " + caption, ...content].filter(Boolean).join("\n"),
      });
    }
    group = [];
    content = [];
  }
  for (const [i, page] of pages.entries()) {
    if (i && /(?:Cite as:|SUPREME COURT OF THE UNITED STATES)/i.test(page.slice(0, 350))) break;
    for (const raw of page.split("\n")) {
      const line = plain(raw);
      if (!line || /^\d+$/.test(line)) continue;
      const match = line.match(/^(\d{1,3}(?:[-–A-Z]\d{1,6}|,?\s+ORIG\.?))\s*\)?\s+(.+)$/i);
      if (match && !/^[a-z]/.test(match[2])) {
        if (content.length) flush();
        group.push({ docket: match[1].replaceAll("–", "-"), caption: match[2], page: i + 1 });
      } else if (/^\(\d+[-–A-Z]\d+\)\s*\)?$/.test(line) && group.length) {
        group.at(-1)!.docket += " " + line.split(" ")[0];
      } else if (/^(?:CERTIORARI|ORDERS?|REHEARINGS?|HABEAS CORPUS|MANDAMUS|PROHIBITION|APPEALS?|MOTIONS?|APPLICATIONS?|MISCELLANEOUS|NOTE|JURISDICTION|DECREES?|PENDING CASES)\b[ A-Z,–—-]*$/.test(line)) {
        flush();
        heading = line;
      } else if (group.length) content.push(line);
    }
  }
  flush();
  if (!rows.length) console.error("No separate docket rows", file.url, plain(text).slice(0, 175));
  return [{
    title: file.type + " — " + file.date,
    description: rows.length ? "Supreme Court dispositions for " +
      (rows.length === 1 ? rows[0].title + " (No. " + rows[0].fields.docket + ")." :
        rows.length + " docket entries, including " + rows[0].title.replace(/\.$/, "") + ".") :
      "Supreme Court business for the " + file.term + " Term, issued " + file.date + ".",
    fields: { volume }, text,
  }, ...rows];
}
