import { availableParallelism } from "node:os";
import { SaxesParser } from "saxes";
import wtf from "wtf_wikipedia";
import { convert, type Batch } from "./parallel";
import type { Archive } from "./source";

type Parse = (template: string, fields: string[]) => Record<string, unknown>;
type Renderer = (template: string, results: unknown[], parse: Parse) => string;
wtf.extend((_models: unknown, templates: Record<string, Renderer>) => {
  // A citation request can wrap the entire lead. Keep its first argument.
  templates["citation needed span"] = templates.nowrap;

  // Blank WDL cells have no positional list. Keep the surrounding table
  // and delegate populated cells to the original renderer.
  const renderRecord = templates["win draw lose"];
  templates.wdl = templates["win draw lose"] = (template, results, parse) =>
    Array.isArray(parse(template, []).list) ? renderRecord(template, results, parse) : "";

  // Template precision is passed directly to toFixed by the default renderer.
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

/** Keep a single-line source preview, preferring a whole word at the cutoff. */
function preview(value?: string | null): string | undefined {
  const text = value?.trim().replace(/\s+/gu, " ");
  if (!text) return undefined;
  if (text.length <= 255) return text;

  // Count Unicode code points and copy only the preview into retained metadata.
  const prefix: string[] = [];
  for (const character of text) {
    if (prefix.length === 255) {
      const space = prefix.lastIndexOf(" ");
      if (character !== " " && space > 0) prefix.length = space;
      break;
    }
    prefix.push(character);
  }
  return prefix.join("").trimEnd();
}

function shortDescription(document: ReturnType<typeof wtf>) {
  for (const item of document.templates()) {
    const { template, description } = item.json() as Record<string, unknown>;
    if (template !== "short description" || typeof description !== "string") continue;
    const text = description.trim().replace(/\s+/gu, " ");
    return text && text.toLowerCase() !== "none" ? text : undefined;
  }
}

// wtf_wikipedia separates tables from prose. Some lists have only their
// title above the table, and unnamed columns get synthetic keys like col1.
function tableDescription(document: ReturnType<typeof wtf>) {
  for (const table of document.tables()) {
    const rows = table.json();
    if (!Array.isArray(rows) || !rows.length) continue;
    const headings = Object.keys(rows[0]).filter(key =>
      !/^col\d+$/i.test(key) && /\p{L}/u.test(key) && !/[<>[\]{}|]/.test(key));
    if (headings.length < 2) continue;
    const columns = new Intl.ListFormat("en").format(headings);
    return preview(`${rows.length} ${rows.length === 1 ? "entry" : "entries"} with columns for ${columns}.`);
  }
}

function articleDescription(document: ReturnType<typeof wtf>, name: string, data: string) {
  const repeatsTitle = (value: string) => value === name || value === `${name}.`;
  const native = preview(shortDescription(document));
  if (native && !repeatsTitle(native)) return native;

  // Later sections (such as See also) can make a title-only lead look distinct.
  const opening = preview(data);
  if (opening && repeatsTitle(opening)) return tableDescription(document);
  if (data.startsWith(name + "\n") || data.startsWith(name + ".\n")) {
    const lead = preview(document.section(0)?.text({}));
    if (lead && repeatsTitle(lead)) return tableDescription(document) ?? opening;
  }
  return opening;
}

export function article(title: string, text: string) {
  if (!text.trim() || /^\s*#redirect(?=\s|\[|$)/i.test(text)) return;
  const url = articleUrl(title);
  try {
    const document = wtf(text, { lang: "en" });
    const data = document.text().trim();
    if (!data) return;
    // The default storage cap can omit a body while still indexing the article.
    if (Buffer.byteLength(data) > 4 * 1024 * 1024) {
      throw new Error("Extracted article exceeds the 4 MiB body storage limit");
    }
    const name = preview(title);
    const description = name && articleDescription(document, name, data);
    if (!name || !description || description === name) {
      throw new Error("Expected a title and a distinct article description");
    }
    const meta = { title: name, description };
    return { url, meta, body: { filetype: "txt", data_type: "text/plain", data } };
  } catch (cause) {
    throw new Error(`Cannot extract ${url}: ${String(cause)}`, { cause });
  }
}

async function* batches(input: AsyncIterable<Uint8Array>, range: Pick<Archive, "first" | "last">) {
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

  let batch: Batch = [];
  let size = 0;
  for await (const bytes of input) {
    xml.write(decoder.decode(bytes, { stream: true }));
    for (const { title, text } of pages) {
      // Keep very large articles in their own batch without splitting them.
      const length = title.length + text.length;
      if (batch.length && (batch.length >= 16 || size + length > 128 * 1024)) {
        yield batch;
        batch = [];
        size = 0;
      }
      batch.push({ title, text });
      size += length;
    }
    pages.length = 0;
  }
  xml.write(decoder.decode()).close();
  if (!previous) throw new Error("Empty Wikipedia archive");
  if (batch.length) yield batch;
}

export async function* parseXml(input: AsyncIterable<Uint8Array>, range: Pick<Archive, "first" | "last">,
                                workers = Math.min(8, availableParallelism())) {
  const inputBatches = batches(input, range);
  if (workers === 1) {
    for await (const batch of inputBatches) {
      for (const { title, text } of batch) {
        const doc = article(title, text);
        if (doc) yield doc;
      }
    }
    return;
  }
  yield* convert(inputBatches, workers);
}
