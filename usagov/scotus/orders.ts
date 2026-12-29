import { clean, comparable, type Entry } from "./documents";
import { opinion, uniquePages } from "./opinions";
import { plain, type Source } from "./source";

// A list can dispose of several adjacent dockets with one paragraph. Keep the
// complete PDF as the parent, including attachments and undocketed business.
export function orderEntries(file: Source, pages: string[]): Entry[] {
  const text = pages.join("\n");
  if (file.type.startsWith("Rules of ")) {
    const order = pages.find(p => /\bORDERED\b/i.test(p) && /(?:SUPREME COURT|amend)/i.test(p));
    if (!order) throw new Error("Review rule order " + file.url);
    return [{ title: file.type, nativeTitle: true, description: "Supreme Court order of " + file.date +
      " transmitting amendments to Congress.", fields: { type: "Rulemaking order" }, text: order }];
  }
  const volume = text.match(/ORDER LIST:\s*(\d+)\s*U\.\s*S\./i)?.[1];
  const bylineBlock = plain(clean(text.slice(0, 1500)).replace(/([A-Z])-\n(?=[A-Z])/g, "$1").replace(/_+/g, ""));
  const application = bylineBlock.match(
    /SUPREME COURT OF THE UNITED STATES No\. (\d+[-–A-Z]\d+) (.+?) ON (?:APPLICATION|PETITION|WRIT|APPEAL)\b/,
  );
  if (application) {
    const docket = application[1].replace("–", "-");
    const fields = { parties: application[2], docket, type: file.type, date: file.date };
    return uniquePages(opinion(file, fields, pages.join("\f")));
  }
  const single = plain(text.slice(0, 1800)).match(
    /^Supreme Court of the United States\s+Nos?\.\s*(\d+[-–A-Z]\d+|[0-9]+,\s*Orig\.)(?:\s*\([^)]*\))?\s+(.+?)\s+(?:ORDER|UPON CONSIDERATION)\b/i,
  );
  if (single) {
    const docket = single[1].replace("–", "-");
    const parties = single[2].replace(/\s+(?:Applicants?|Petitioners?) v\. /i, " v. ");
    return [{ title: parties, description: file.type + " · No. " + docket + " · " + file.date,
      fields: { docket, parties, volume }, text }];
  }
  const statement = bylineBlock.match(
    /\bStatement of (.+?) SUPREME COURT OF THE UNITED STATES (.+?) (?:ON (?:PETITION|APPLICATION|WRIT|APPEAL)|No\.)/i,
  );
  const number = bylineBlock.match(/\bNo\.\s*(\d+[-–A-Z]\d+)/);
  if (statement && number) {
    const [, credit, parties] = statement;
    const author = credit.replace(/, J\./g, "").replace(/\b[A-Z][A-Z]+\b/g, s => s[0] + s.slice(1).toLowerCase());
    const docket = number[1].replace("–", "-");
    return [{ title: parties, nativeTitle: true,
      description: "Statement of " + credit + " · No. " + docket + " · " + file.date,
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
    // Recusal notices also mention the Court by name. Only a new opinion
    // heading ends the list, even when a notice continues on the next leaf.
    if (i && /^\s*(?:Cite as:|SUPREME COURT OF THE UNITED STATES\s*$)/m.test(page.slice(0, 350))) break;
    for (const raw of page.split("\n")) {
      const line = plain(raw);
      if (!line || /^\d+$/.test(line)) continue;
      const match = line.match(/^\(?(D[-–]\d+|\d{1,2}[-–A-Z]\d{1,6}|\d{1,3},?\s+ORIG\.?)\s*\)?\s+(.+)$/i);
      if (match && !/^[a-z]/.test(match[2])) {
        if (content.length) flush();
        group.push({ docket: match[1].replaceAll("–", "-"), caption: match[2], page: i + 1 });
      } else if (/^\(\d+[-–A-Z]\d+\)\s*\)?$/.test(line) && group.length) {
        group.at(-1)!.docket += " " + line.split(" ")[0];
      } else if (/^(?:CERTIORARI|ORDERS?|SUMMARY DISPOSITIONS|ATTORNEY DISCIPLINE|REHEARINGS?|HABEAS CORPUS|MANDAMUS|PROHIBITION|APPEALS?|MOTIONS?|APPLICATIONS?|MISCELLANEOUS|NOTE|JURISDICTION|DECREES?|PENDING CASES)\b[ A-Z,–—-]*$/.test(line)) {
        flush();
        heading = line;
      } else if (group.length) content.push(line);
    }
  }
  flush();
  const business = !rows.length && plain(text.slice(0, 1200)).match(/\b\d{4} ORDER (.+)/i)?.[1];
  if (!rows.length) console.error("No separate docket rows", file.url, plain(text).slice(0, 175));
  return [{
    title: file.type + " — " + file.date,
    description: rows.length ? "Supreme Court dispositions for " +
      (rows.length === 1 ? rows[0].title + " (No. " + rows[0].fields.docket + ")." :
        rows.length + " docket entries, including " + rows[0].title.replace(/\.$/, "") + ".") :
      business || "Supreme Court business for the " + file.term + " Term, issued " + file.date + ".",
    fields: { volume }, text,
  }, ...rows];
}
