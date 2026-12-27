import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { urlFor, type Filing } from "./inventory";

const omitted = new Set(["head", "script", "style", "noscript", "svg", "ix:header", "ix:hidden"]);
const blocks = new Set(["br", "div", "p", "section", "li", "tr", "table", "h1", "h2", "h3", "h4", "h5", "h6"]);

export function primary(content: string, form: string) {
  if (/<\/(?:SEC|IMS)-HEADER>\s*<\/(?:SEC|IMS)-DOCUMENT>/i.test(content) &&
      /ACCESSION NUMBER:\s*\d{10}-\d\d-\d{6}/i.test(content))
    return { missing: "SEC submission contains a header only." };
  const envelope = /^<DOCUMENT>\s*$/im.test(content);
  if (envelope) {
    const part = content.split(/^<DOCUMENT>\s*$/im).find(p =>
      /^<TYPE>\s*([^\r\n<]+)/im.exec(p)?.[1]?.trim().toUpperCase() === form);
    // Some complete SEC envelopes contain only another form. A missing
    // header or truncated download is not evidence of a missing primary.
    if (!part && /CONFORMED SUBMISSION TYPE:\s*\S+/i.test(content) &&
        /^<TYPE>[^\r\n]+/im.test(content) && /<\/(?:SEC|IMS)-DOCUMENT>/i.test(content))
      return { missing: "SEC submission contains no matching document type." };
    // Older submissions sometimes spell the closing tag as a bare /TEXT.
    // Never cross the primary DOCUMENT boundary into a separate exhibit.
    const match = part && /<TEXT>([\s\S]*?)(?:<\/TEXT>|^\/TEXT[ \t]*\r?$|<\/DOCUMENT>)/im.exec(part);
    if (!match) throw Error("No primary " + form + " in SEC submission");
    // Only a verified primary section can establish an empty source.
    const section = match[1].trim();
    if (!section) return null;
    if (section.length < 3 && !section.includes("\0"))
      return { missing: "SEC primary section contains fewer than three characters." };
    if (/^\[\.[\w.-]+\]\d+(?:-\d+)?$/i.test(section))
      return { missing: "SEC primary section contains only a page reference." };
    content = section;
  }
  if (!/<(?:html|body|div|p|head|!doctype)\b/i.test(content)) return content.trim();
  const chunks: string[] = [];
  function collect(node: DefaultTreeAdapterTypes.Node) {
    if (node.nodeName === "#text" && "value" in node) chunks.push(node.value.replace(/\s+/g, " "));
    if (!("childNodes" in node)) return;
    const tag = node.nodeName;
    if (omitted.has(tag) || "attrs" in node && node.attrs.some(a =>
      a.name === "hidden" || a.name === "style" && /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(a.value))) return;
    if (blocks.has(tag)) chunks.push("\n");
    for (const child of node.childNodes) collect(child);
    if (blocks.has(tag)) chunks.push("\n");
    if (tag === "td" || tag === "th") chunks.push(" ");
  }
  collect(parse(content));
  const text = chunks.join("").replace(/ +/g, " ").replace(/ *\n[\s]*/g, "\n").trim();
  // Some complete primary sections contain just a document head or HTML tags.
  if (envelope && !text) return { missing: "SEC primary HTML has no visible body text." };
  return text;
}

export function usable(text: string) {
  return !!text && !text.includes("\0") && /[a-z]{3}/i.test(text) &&
    !/Your Request Originates from an Undeclared Automated Tool|Request Rate Threshold Exceeded|^Access Denied|^(?:%PDF-|GIF8[79]a|begin 644 )|^-----BEGIN PRIVACY-ENHANCED MESSAGE/i.test(text);
}

let next = 0;
let queue = Promise.resolve();

// Enforce spacing at actual request start, even after a slow parse or backoff.
export function permit() {
  queue = queue.then(async () => {
    while (next > Date.now()) await Bun.sleep(Math.max(1, next - Date.now()));
    next = Date.now() + 130;
  });
  return queue;
}

export function locations(f: Filing) {
  const envelope = urlFor({ ...f, filename: "" });
  const alternate = envelope.replace(f.accession + ".txt", f.accession.replaceAll("-", "") + "/" + f.accession + ".txt");
  return [...new Set([urlFor(f), envelope, alternate])];
}

export async function fromSEC(f: Filing) {
  const urls = locations(f);
  const missing = new Set<string>();
  for (let attempt = 0; attempt < 6; attempt++) {
    const url = urls[attempt % urls.length];
    if (missing.has(url)) continue;
    try {
      await permit();
      const response = await fetch(url, { headers: { "User-Agent": "Corpus Sys hello@runcorpus.com" },
        signal: AbortSignal.timeout(90000), redirect: "error" });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 404) {
          missing.add(url);
          continue;
        }
        if ([403,429].includes(response.status)) next = Math.max(next, Date.now() + 60000);
        throw Error("HTTP " + response.status);
      }
      const bytes = await response.bytes();
      let content: string;
      try { content = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
      catch { content = new TextDecoder("windows-1252").decode(bytes); }
      if (url.endsWith("/" + f.accession + ".txt")) {
        const accession = /ACCESSION NUMBER:\s*(\d{10}-\d\d-\d{6})/i.exec(content)?.[1]
          ?? /<(?:SEC|IMS)-DOCUMENT>\s*(\d{10}-\d\d-\d{6})/i.exec(content)?.[1];
        if (accession !== f.accession) throw Error("SEC submission identity mismatch");
      }
      const text = primary(content, f.form);
      if (typeof text === "string" && !usable(text)) throw Error("Missing SEC text");
      if (attempt) console.error("Recovered SEC filing", f.accession, "on attempt", attempt + 1);
      return text;
    } catch (error) {
      if (attempt === 5) throw Error(url + " " + error);
      await Bun.sleep(1000 * 2 ** attempt);
    }
  }
  throw Error("SEC filing unavailable " + f.accession);
}
