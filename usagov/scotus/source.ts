import { decodeHTML } from "entities";
import { unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const court = "https://www.supremecourt.gov";
export const dates = court + "/opinions/datesofdecisions.pdf";
export const plain = (s: string) => s.replace(/\s+/gu, " ").trim();
const cell = (s: string) => plain(decodeHTML(s.replace(/<[^>]+>/g, "")));

export type Case = {
  type: string; date: string; docket: string; parties: string; author: string;
  citation?: string; part?: string; holding?: string; page?: number;
  revised?: string; original?: string; alternate?: string; revisions?: string;
};
export type Source = {
  url: string; term: string; type: string;
  volume?: number; date?: string; cases: Case[];
};

function date(s: string) {
  const parts = s.match(/^(\d\d?)\/(\d\d?)\/(\d\d)$/);
  if (!parts) throw new Error("Unexpected table date " + s);
  const [, m, d, y] = parts;
  return "20" + y + "-" + m.padStart(2, "0") + "-" + d.padStart(2, "0");
}

function pdf(path: string) {
  const url = new URL(path, court + "/opinions/");
  if (url.origin !== court || url.search || !/\.pdf$/i.test(url.pathname)) throw new Error("Unexpected PDF " + path);
  return url.href;
}

export function reports(html: string) {
  const volumes: Source[] = [];
  for (const [, link, path, text] of html.matchAll(/<a id='(\d+)'[^>]*?href='([^']+)'[^>]*>([\s\S]*?)<\/a>/gi)) {
    const label = cell(text);
    const term = label.match(/\(([\d, -]+) Term/i)?.[1];
    const volume = Number(label.match(/^Volume (\d+)/)?.[1]);
    if (!term || !volume || volume !== Number(link)) throw new Error("Unknown report " + label);
    const type = !path.includes("preliminaryprint") ? "Bound volume" : "Preliminary print";
    volumes.push({ url: pdf(path), volume, term, type, cases: [] });
  }
  const present = new Set(volumes.map(v => v.volume!));
  if (present.size < 608 || Math.min(...present) !== 2 || Math.max(...present) !== present.size + 1) {
    throw new Error("Incomplete U.S. Reports inventory");
  }
  return volumes;
}

export function orders(html: string, term: string) {
  const items: Source[] = [];
  for (const [, issued, path, label] of html.matchAll(/>(\d\d?\/\d\d?\/\d\d) (?:&nbsp;)?<\/span>\s*<span[^>]+><a href='([^']+)'[^>]*>([^<]+)<\/a>/gi)) {
    items.push({ url: pdf(path), term, type: cell(label), date: date(issued), cases: [] });
  }
  if (items.length !== [...html.matchAll(/href=['"]\/orders\/courtorders[/\\]/gi)].length) {
    throw new Error("Unparsed order links for " + term);
  }
  return items;
}

export function opinions(html: string, type: string, term: string, files: Map<string, Source>) {
  let count = 0;
  for (const [row] of html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)) {
    const links = [...row.matchAll(/<a href='([^']+\.pdf(?:#page=\d+)?)'([^>]*)>([\s\S]*?)<\/a>/gi)];
    if (!links.length) continue;
    count += links.length;
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(m => cell(m[1]));
    const [, path, attrs, name] = links[0];
    const [linked, page] = pdf(path).split("#page=");
    // Some order opinions still point to an earlier proof or a retired filename.
    // Resolve against the print catalog by volume AND part, never volume alone.
    const part = linked.match(/\/(\d+US\d+PP)/i)?.[1];
    const url = page && part ? [...files.keys()].find(name =>
      name.toLowerCase().includes("/" + part.toLowerCase())) ?? linked : linked;
    const chamber = type === "In-chambers opinion";
    const year = chamber ? cells[0] : term;
    const [issued, docket] = cells.slice(chamber ? 1 : -5);
    const cite = cells.at(-1)!;
    const item: Case = {
      type, date: date(issued), docket: docket.replaceAll("–", "-"), parties: cell(name),
      author: cells.at(-2)!, holding: cell(attrs.match(/title="([^"]*)"/)?.[1] ?? "") || undefined,
      ...(page ? { page: Number(page) } : {}),
    };
    if (/^\d+\/\d+$/.test(cite)) item.part = cite;
    else if (cite) item.citation = cite.replace(/U\.\s*S\.?/, "U.S.");
    if (!item.docket || !item.parties) throw new Error("Incomplete case " + url);
    if (links.length > 1) {
      const revisions = links.slice(1).map(m => ({ url: pdf(m[1]), date: date(cell(m[3])) }));
      item.revised = revisions.map(r => r.date).sort().at(-1);
      item.revisions = revisions.map(r => r.url).join(" ");
      for (const rev of revisions) {
        if (files.has(rev.url)) throw new Error("Duplicate revision " + rev.url);
        files.set(rev.url, { url: rev.url, term: year, type: "Revision", cases: [
          { ...item, revised: rev.date, type: "Revision", original: url, revisions: undefined },
        ] });
      }
    }
    if (linked !== url && !linked.endsWith("/592US2PP_web.pdf") && linked.toLowerCase() !== url.toLowerCase()) {
      item.alternate = pdf(path);
    }
    if (page && !files.has(url)) throw new Error("Unlisted report " + url);
    if (!files.has(url)) files.set(url, { url, term: year, type, cases: [] });
    files.get(url)!.cases.push(item);
  }
  if (count !== [...html.matchAll(/href=['"]\/opinions\/[^'"]+\.pdf/gi)].length) {
    throw new Error("Unparsed opinion links for " + type + " " + term);
  }
}

// Count successful response bodies, including the inventory and GPO lookups.
export const downloads = { bytes: 0, notModified: 0 };
let next = 0;
export async function download(url: string, modified?: string) {
  for (let attempt = 0; ; attempt++) {
    if (url.startsWith(court + "/")) {
      await Bun.sleep(Math.max(0, next - Date.now()));
      next = Date.now() + 1010; // Court crawl delay
    }
    try {
      const response = await fetch(url, {
        headers: { "User-Agent": "Corpus Library (https://github.com/runcorpus/library)",
          ...(url.includes("?term=") ? { "Cache-Control": "no-cache" } : {}),
          ...(modified ? { "If-Modified-Since": new Date(modified).toUTCString() } : {}) },
        signal: AbortSignal.timeout(180_000),
      });
      if (response.status === 304 && modified) {
        downloads.notModified++;
        return;
      }
      if (!response.ok) throw new Error("HTTP " + response.status + " at " + url);
      const bytes = await response.bytes();
      if (url.endsWith(".pdf") || url.endsWith(".PDF")) {
        if (!new TextDecoder().decode(bytes.subarray(0, 1024)).includes("%PDF-")) throw new Error("Invalid PDF " + url);
      }
      const changed = response.headers.get("last-modified");
      downloads.bytes += bytes.length;
      return { bytes, modified: changed ? new Date(changed).toISOString() : undefined };
    } catch (error) {
      if (attempt >= 4) throw error;
      console.error("Retrying", url, String(error));
      await Bun.sleep(2000 * 2 ** attempt);
    }
  }
}

async function read(url: string) {
  const result = (await download(url))!;
  console.error("Index", url, result.bytes.length);
  // Some Court servers wrap the same PDF and page in their viewer. Unwrap
  // local links before counting them and validating each PDF with pdf().
  const html = new TextDecoder().decode(result.bytes);
  return html.replace(/(href=['"])\/pdfviewer\/viewer\.html\?file=([^'"]*)/gi, (_, href, path) => {
    if (!/^\/(?:opinions|orders|pdfs)\/[^?&#]+\.pdf(?:#page=\d+)?$/i.test(path)) {
      throw new Error("Unexpected PDF viewer target " + path);
    }
    return href + path;
  });
}

function openingDay(year: number) {
  const first = new Date(Date.UTC(year, 9, 1));
  first.setUTCDate(1 + (8 - first.getUTCDay()) % 7); // First Monday in October.
  return first.toISOString().slice(0, 10);
}

// A page can have the requested heading but another term's rows. Check
// issue dates (not revision dates) before adding any links to the catalog.
function termMismatch(html: string, year: string, current: boolean) {
  const heading = html.match(/\bTerm Year:\s*(\d{4})\b/)?.[1];
  if (heading !== year) return "heading " + (heading ?? "missing");
  const start = openingDay(Number(year));
  const end = openingDay(Number(year) + 1);
  let rows = 0;
  for (const [, issued] of html.matchAll(/<(?:td|span)\b[^>]*>\s*(\d\d?\/\d\d?\/\d\d)\s*(?:&nbsp;)?<\/(?:td|span)>/gi)) {
    const day = date(issued);
    // The 2021 order table repeats the next opening list under a retired URL.
    if (year === "2021" && day === "2022-10-03" && html.includes("100322zor_c18e.pdf")) continue;
    if (day < start || day >= end) return "row dated " + day;
    rows++;
  }
  if (!rows && (!current || /href=['"]\/(opinions|orders)\/[^'"]+\.pdf/i.test(html))) return "no dated rows";
}

async function termPage(prefix: string, key: string, current = false) {
  const year = "20" + key;
  const url = prefix + key;
  for (const suffix of ["", "?term=" + year, "?term=" + key]) {
    const html = await read(url + suffix);
    const mismatch = termMismatch(html, year, current);
    if (!mismatch) return html;
    console.error("Unexpected term", url + suffix, "expected", year, "received", mismatch);
  }
  throw new Error("Unexpected term after retries at " + url);
}

export async function inventory() {
  const volumes = reports(await read(court + "/opinions/USReports.aspx"));
  const files = new Map(volumes.map(v => [v.url, v]));
  if (files.size !== volumes.length) throw new Error("Duplicate report URL");
  const home = await read(court + "/opinions/opinions.aspx");
  const current = home.match(/href="slipopinion\/(\d\d)"/)?.[1];
  if (!current) throw new Error("No current term");
  for (const [path, type, first] of [
    ["orders/ordersofthecourt", "Orders", 2010],
    ["opinions/slipopinion", "Opinion", 2018],
    ["opinions/relatingtoorders", "Opinion relating to an order", 2018],
  ] as const) {
    const prefix = court + "/" + path + "/";
    const latest = await termPage(prefix, current, true);
    const terms = [...latest.matchAll(/hypTyear"[^>]*href="(\d\d)">(\d{4})</g)];
    for (let year = first; year <= Number("20" + current); year++) {
      if (!terms.some(([, , term]) => term === String(year))) throw new Error("Missing term " + year + " " + path);
    }
    for (const [, key, term] of terms) {
      if ("20" + key !== term) throw new Error("Unexpected term link " + path + "/" + key);
      const html = key === current ? latest : await termPage(prefix, key);
      if (type !== "Orders") opinions(html, type, term, files);
      else for (const file of orders(html, term)) {
        if (files.has(file.url)) throw new Error("Duplicate order " + file.url);
        files.set(file.url, file);
      }
    }
  }
  opinions(await read(court + "/opinions/in-chambers.aspx"), "In-chambers opinion", "", files);
  return {
    currentTerm: "20" + current,
    files: [...files.values()].sort((a, b) => Number(!!a.volume) - Number(!!b.volume)),
  };
}

async function run(cmd: string[]) {
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const [text, errors, code] = await Promise.all([
    new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
  ]);
  if (code) throw new Error("PDF extraction failed " + errors.slice(-400));
  return text;
}

export async function pages(bytes: Uint8Array, scanned = false) {
  const file = join(tmpdir(), crypto.randomUUID() + ".pdf");
  try {
    await Bun.write(file, bytes);
    // Interpret just the embedded text layer of the scans. Split large files
    // by physical leaf so parallel workers cannot reorder or drop blank pages.
    const count = scanned ? Number(await run(["mutool", "show", file, "trailer/Root/Pages/Count"])) : 0;
    const workers = count > 200 ? Math.min(navigator.hardwareConcurrency, 4) : 1;
    const chunks = await Promise.all(Array.from({ length: workers }, async (_, i) => {
      if (!scanned) return run(["pdftotext", "-layout", file, "-"]);
      const first = Math.floor(i * count / workers) + 1;
      const last = Math.floor((i + 1) * count / workers);
      let part = await run(["mutool", "draw", "-q", "-D", "-N", "-F", "txt", file, first + "-" + last]);
      // Some ABBYY layers (e.g. 175 U.S.) space every digit or letter.
      // Read their explicit word boundaries without MuPDF's gap inference.
      if ((part.match(/\bT E R M\b/g)?.length ?? 0) > 3) {
        const script = join(import.meta.dir, "scan.js");
        part = (await run(["mutool", "run", script, file, String(first), String(last)])).replaceAll("\f\n", "\f");
      }
      if (!count || part.split("\f").length !== last - first + 2) throw new Error("Page count mismatch " + file);
      return part;
    }));
    const text = chunks.join("");
    if (!text.trim()) throw new Error("No embedded text in " + file);
    return text.replace(/\f\s*$/, "").split("\f");
  } finally {
    await unlink(file);
  }
}
