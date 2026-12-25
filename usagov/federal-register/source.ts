const origin = "https://www.govinfo.gov";
const base = origin + "/bulkdata/FR";
const eastern = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" });
export const first = "2000-01-18";
export type Revisions = Record<string, [modifiedMinute: number, issue: number]>;

function date(value: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(value) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw new Error("Invalid Federal Register date: " + value);
  }
  return value;
}

async function get(url: string, allowMissing = false) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) }).catch(error => {
      if (attempt === 3) throw error;
    });
    if (response?.ok || (allowMissing && response?.status === 404)) return response;
    if (response && (attempt === 3 || (response.status !== 429 && response.status < 500))) {
      throw new Error(`GovInfo HTTP ${response.status} for ${url}`);
    }
    await response?.body?.cancel();
    const retry = Number(response?.headers.get("Retry-After"));
    await Bun.sleep(Math.max(retry || 0, 2 ** (attempt + 1)) * 1000);
  }
}

// Check the daily file itself. A month or year ZIP can lag a revised edition.
async function listing(key: string, current: boolean) {
  const response = await get(base + "/" + key.replace("-", "/"), current);
  const items = new Map<string, number>();
  // GovInfo may not create the directory until the first issue of the month.
  // changes() still requires every previously imported date to be present.
  if (response.status === 404) return items;
  const html = await response.text();
  const rows = html.matchAll(/<tr\s+data-name="FR-([\d-]+)\.xml"\s+data-date="([^"]+)"/g);
  for (const [, day, timestamp] of rows) {
    const modified = Date.parse(timestamp.replaceAll("-", " ") + " GMT") / 60_000;
    if (!date(day).startsWith(key) || !Number.isInteger(modified) || items.has(day)) {
      throw new Error("Invalid GovInfo listing for " + day);
    }
    items.set(day, modified);
  }
  const empty = current && html.includes('class="table-bulkdata"') && /<tbody>\s*<\/tbody>/.test(html);
  if ((!items.size && !empty) || items.size !== (html.match(/data-name="[^"]+\.xml"/g) ?? []).length) {
    throw new Error("Missing or unreadable GovInfo issue listing for " + key);
  }
  return items;
}

export async function changes(saved: Revisions) {
  const through = eastern.format(new Date());
  const current = through.slice(0, 7);
  const listed = new Map<string, number>();
  const months = [];
  const month = new Date(first.slice(0, 7) + "-01");
  while (month.toISOString().slice(0, 7) <= current) {
    months.push(month.toISOString().slice(0, 7));
    month.setUTCMonth(month.getUTCMonth() + 1);
  }
  for (let i = 0; i < months.length; i += 4) {
    const pages = await Promise.all(months.slice(i, i + 4).map(key => listing(key, key === current)));
    for (const page of pages) for (const [day, stamp] of page) {
      if (day >= first && day <= through) listed.set(day, stamp);
    }
  }
  for (const [day, [revision]] of Object.entries(saved)) {
    if (!listed.has(day) || listed.get(day)! < revision) {
      throw new Error("Missing or older GovInfo issue for " + day + ". Check publication history before rebuilding.");
    }
  }
  if (!listed.has(first)) throw new Error("Missing first Federal Register issue for " + first);
  return [...listed].filter(([day, modified]) => saved[day]?.[0] !== modified).sort(([a], [b]) => a.localeCompare(b));
}

async function download([day, revision]: [string, number]) {
  const path = day.slice(0, 7).replace("-", "/") + "/FR-" + day + ".xml";
  const response = await get(base + "/" + path);
  const modified = Date.parse(response.headers.get("Last-Modified") ?? "");
  if (Math.floor(modified / 60_000) !== revision) throw new Error("GovInfo revision changed. Retry " + path);
  return { day, revision, bytes: await response.bytes() };
}

// Bound the number of XML files in memory and commit in publication order.
export async function* editions(todo: [string, number][]) {
  for (let i = 0; i < todo.length; i += 4) {
    yield* await Promise.all(todo.slice(i, i + 4).map(download));
  }
}

export async function issueMetadata(day: string) {
  return (await get(`${origin}/metadata/pkg/FR-${day}/mods.xml`)).bytes();
}

export function urlFor(day: string, id: string) {
  // GovInfo also uses numeric granule IDs, e.g. granule293 on 2006-04-07.
  if (!/^granule\d+$/.test(id) && !/^[A-Z\d]+(?:-[A-Z\d]+)+$/i.test(id)) {
    throw new Error("Invalid GovInfo access ID: " + id);
  }
  return `${origin}/content/pkg/FR-${day}/html/${id}.htm`;
}

export async function article(url: string, number: string) {
  const response = await get(url);
  const bytes = await response.bytes();
  let html: string;
  try {
    html = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    html = new TextDecoder("windows-1252").decode(bytes);
  }
  const parts: string[] = [];
  new HTMLRewriter().on("pre", { text(t) { parts.push(t.text); } }).transform(html);
  const raw = parts.join("").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
  const marker = `[FR Doc No: ${number}]`;
  if (!raw.includes(marker)) throw new Error("GovInfo article mismatch: " + url);
  return raw.slice(raw.indexOf(marker) + marker.length).trim();
}

// Only revised issues require comparing the old URLs for deletions.
export async function priorUrls(snapshot: string, revised: Set<string>) {
  const urls = new Map([...revised].map(day => [day, new Set<string>()]));
  if (!urls.size) return urls;
  let cursor = "";
  do {
    const args = cursor ? ["--cursor", cursor] : [];
    const page = await Bun.$`corpus scan ${snapshot} --limit 4096 --json ${args}`.json();
    for (const { url } of page.items) {
      const day = url.match(/^https:\/\/www\.govinfo\.gov\/content\/pkg\/FR-(\d{4}-\d\d-\d\d)\/html\//)?.[1];
      if (!day) throw new Error("Unrecognized Federal Register document: " + url);
      urls.get(day)?.add(url);
    }
    cursor = page.cursor;
  } while (cursor);
  for (const [day, entries] of urls) {
    if (!entries.size) throw new Error("Missing prior URLs for " + day);
  }
  return urls;
}
