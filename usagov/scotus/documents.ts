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
  return s.replace(/\u00ad/g, "").replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n")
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
  const meta: Fields & { title: string; description: string; type: string } = {
    title, description, term: file.term, date: file.date, type: file.type, modified, ...entry.fields,
  };
  return {
    url, meta,
    body: { filetype: "txt", data_type: "text/plain", data: clean(entry.text) },
  };
}
