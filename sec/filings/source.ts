import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { urlFor, type Filing } from "./inventory";

const omitted = new Set(["head", "script", "style", "noscript", "svg", "ix:header", "ix:hidden"]);
const blocks = new Set(["br", "div", "p", "section", "li", "tr", "table", "h1", "h2", "h3", "h4", "h5", "h6"]);

export function primary(content: string, form: string) {
  if (/<\/(?:SEC|IMS)-HEADER>\s*<\/(?:SEC|IMS)-DOCUMENT>/i.test(content) &&
      /ACCESSION NUMBER:\s*\d{10}-\d\d-\d{6}/i.test(content))
    return { missing: "SEC submission contains a header only." };
  if (/^<DOCUMENT>\s*$/im.test(content)) {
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
    if (!match[1].trim()) return null;
    if (/^\[\.[\w.-]+\]\d+(?:-\d+)?$/i.test(match[1].trim()))
      return { missing: "SEC primary section contains only a page reference." };
    content = match[1];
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
  return chunks.join("").replace(/ +/g, " ").replace(/ *\n[\s]*/g, "\n").trim();
}

export function usable(text: string) {
  return !!text && !text.includes("\0") && /[a-z]{3}/i.test(text) &&
    !/Your Request Originates from an Undeclared Automated Tool|Request Rate Threshold Exceeded|^Access Denied|^(?:%PDF-|GIF8[79]a|begin 644 )|^-----BEGIN PRIVACY-ENHANCED MESSAGE/i.test(text);
}

let next = 0;
// Serialize request starts (including retries), allowing reads to overlap.
async function request(url: string, form: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      const at = next = Math.max(Date.now(), next + 150);
      await Bun.sleep(at - Date.now());
      const response = await fetch(url, { headers: { "User-Agent": "Corpus Sys hello@runcorpus.com" },
        signal: AbortSignal.timeout(90000), redirect: "error" });
      if (response.status === 404) {
        await response.body?.cancel();
        return;
      }
      if (!response.ok) {
        await response.body?.cancel();
        if ([403,429].includes(response.status)) next = Math.max(next, Date.now() + 60000);
        throw Error("HTTP " + response.status);
      }
      const bytes = await response.bytes();
      let content: string;
      try { content = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
      catch { content = new TextDecoder("windows-1252").decode(bytes); }
      const text = primary(content, form);
      if (typeof text !== "string") return text;
      if (!usable(text)) throw Error("Missing SEC text");
      return text;
    } catch (error) {
      if (attempt >= 4) throw Error(url + " " + error);
      await Bun.sleep(1500 * 2 ** attempt);
    }
  }
}

export async function fromSEC(f: Filing) {
  const url = urlFor(f);
  const text = await request(url, f.form);
  if (text !== undefined) return text;
  const envelope = urlFor({ ...f, filename: "" });
  if (url !== envelope) {
    const fallback = await request(envelope, f.form);
    if (fallback !== undefined) return fallback;
  }
  throw Error("SEC filing unavailable " + url);
}
