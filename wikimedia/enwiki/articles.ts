import { SaxesParser } from "saxes";
import wtf from "wtf_wikipedia";
import type { Archive } from "./source";

// wtf_wikipedia passes template precision directly to toFixed. A single
// out-of-range value would otherwise abort an entire archive.
type Parse = (template: string, fields: string[]) => Record<string, string>;
type Renderer = (template: string, results: unknown[], parse: Parse) => string;
wtf.extend((_models: unknown, templates: Record<string, Renderer>) => {
  templates.pct = templates.percentage = (template, _, parse) => {
    const fields = parse(template, ["numerator", "denominator", "decimals"]);
    const value = Number(fields.numerator) / Number(fields.denominator) * 100;
    const decimals = Math.max(0, Math.min(100, Number(fields.decimals) || 0));
    const result = value.toFixed(decimals);
    return (fields.pad ? result : result.replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1")) + "%";
  };
});

type Page = { title: string; ns: string; id: string; text: string; redirect: boolean; revisions: number };

export function articleUrl(title: string) {
  const slug = encodeURIComponent(title.replaceAll(" ", "_"))
    .replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return `https://en.wikipedia.org/wiki/${slug}`;
}

function shortDescription(document: ReturnType<typeof wtf>) {
  for (const item of document.templates()) {
    const { template, description } = item.json() as Record<string, unknown>;
    if (template !== "short description" || typeof description !== "string") continue;
    const text = description.trim().replace(/\s+/gu, " ");
    return text && text.toLowerCase() !== "none" ? text : undefined;
  }
}

export function article(title: string, text: string) {
  if (!text.trim() || /^\s*#redirect(?=\s|\[|$)/i.test(text)) return;
  const url = articleUrl(title);
  try {
    const document = wtf(text, { lang: "en" });
    const data = document.text().trim();
    if (!data) return;
    const description = shortDescription(document);
    const meta = { title, ...(description && description !== title && { description }) };
    return { url, meta, body: { filetype: "txt", data_type: "text/plain", data } };
  } catch (cause) {
    throw new Error(`Cannot extract ${url}`, { cause });
  }
}

export async function* parseXml(input: AsyncIterable<Uint8Array>, range: Pick<Archive, "first" | "last">) {
  const xml = new SaxesParser();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const path: string[] = [];
  let page: Page | undefined;
  let previous = 0;
  const pages: Page[] = [];

  xml.on("opentag", ({ name, attributes }) => {
    if (!path.length && (name !== "mediawiki" || attributes["xml:lang"] !== "en")) {
      throw new Error("Expected an English MediaWiki export");
    }
    if (name === "page") {
      if (path.length !== 1) throw new Error("Invalid page nesting");
      page = { title: "", ns: "", id: "", text: "", redirect: false, revisions: 0 };
    }
    if (page && path.at(-1) === "page") {
      if (name === "redirect") page.redirect = true;
      if (name === "revision") page.revisions++;
    }
    path.push(name);
  });
  function append(value: string) {
    if (!page) return;
    const field = path.at(-1);
    if (path.at(-2) === "page" && (field === "id" || field === "title" || field === "ns")) {
      page[field] += value;
    }
    if (field === "text" && path.at(-2) === "revision" && page.ns === "0") page.text += value;
  }
  xml.on("text", append);
  xml.on("cdata", append);
  xml.on("closetag", () => {
    if (path.pop() !== "page" || !page) return;
    const id = Number(page.id);
    if (!Number.isSafeInteger(id) || id <= previous || id < range.first || id > range.last) {
      throw new Error(`Unexpected page ID ${page.id} after ${previous}`);
    }
    if (!page.title || !page.ns || page.revisions !== 1) throw new Error(`Invalid current page ${id}`);
    previous = id;
    if (page.ns === "0" && !page.redirect) pages.push(page);
    page = undefined;
  });

  for await (const bytes of input) {
    xml.write(decoder.decode(bytes, { stream: true }));
    for (const page of pages) {
      const document = article(page.title, page.text);
      if (document) yield document;
    }
    pages.length = 0;
  }
  xml.write(decoder.decode()).close();
  if (!previous) throw new Error("Empty Wikipedia archive");
}

export async function* articles(path: string, range: Archive) {
  const child = Bun.spawn(["bzip2", "-dc", path], { stdout: "pipe", stderr: "inherit" });
  try {
    yield* parseXml(child.stdout, range);
    if (await child.exited !== 0) throw new Error(`Cannot decompress ${range.name}`);
  } finally {
    if (child.exitCode === null) child.kill();
    await child.exited;
  }
}
