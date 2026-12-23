export interface CurrentEventItem {
  url: string;
  title: string;
  summary: string;
  date: string;
  updatedAt: string | null;
  category: string;
  topics: string[];
  sources: string[];
  wikipediaPath: string;
  revisionId: number | null;
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "mc_cid",
  "mc_eid",
  "ref",
  "source",
  "guccounter",
  "guce_referrer",
  "guce_referrer_sig",
]);

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  ndash: "–",
  mdash: "—",
  hellip: "…",
};

export const MAX_TITLE_CHARS = 120;
const API_ENDPOINT = "https://en.wikipedia.org/w/api.php";
const USER_AGENT = "Corpus/0.1 (+https://runcorpus.com/library/wikimedia/current-events)";
const QUERY_BATCH_SIZE = 50;

export function formatUtcDateIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function formatPortalDayTitle(date: Date): string {
  const year = date.getUTCFullYear();
  const month = MONTH_NAMES[date.getUTCMonth()]!;
  const day = date.getUTCDate();
  return `Portal:Current events/${year} ${month} ${day}`;
}

export function portalDayPath(dateIso: string): string {
  const date = new Date(`${dateIso}T00:00:00.000Z`);
  return `/wiki/${formatPortalDayTitle(date).replace(/ /g, "_")}`;
}

export function canonicalizeUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.pathname.length > 1) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    }
    parsed.hash = "";
    for (const key of [...parsed.searchParams.keys()]) {
      const lower = key.toLowerCase();
      if (lower.startsWith("utm_") || TRACKING_PARAMS.has(lower)) {
        parsed.searchParams.delete(key);
      }
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function decodeEntities(text: string): string {
  return text
    .replace(/&([a-z]+);/gi, (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match)
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)));
}

/**
 * Strip MediaWiki formatting, inline templates, wikilinks, and HTML comments into plain text.
 */
export function cleanWikitext(raw: string): string {
  let text = raw.replace(/<!--[\s\S]*?-->/g, " ");
  text = text
    .replace(/\{\{(?:cvt|convert)\|([^|}]+)\|([^|}]+)(?:\|[^}]*)?\}\}/gi, "$1 $2")
    .replace(/\{\{(?:small|nowrap)\|([^{}]*)\}\}/gi, "$1")
    .replace(/\{\{lang\|[^|}]+\|([^{}]*)\}\}/gi, "$1");
  for (let i = 0; i < 2; i++) {
    text = text.replace(/\{\{[^{}]*\}\}/g, " ");
  }
  text = text
    .replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, "$1")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/'''+/g, "")
    .replace(/''/g, "");
  text = decodeEntities(text);
  return text.replace(/\s+/g, " ").trim();
}

function plainText(value: string) {
  return value.replace(/<sup>(.*?)<\/sup>/gi, "^$1").replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/\s+/gu, " ").trim();
}

function preview(value: string, limit = 255) {
  const text = plainText(value);
  if (!/[\p{L}\p{N}]/u.test(text) || /^(?:\d+|https?:\/\/\S+)$/i.test(text)) return "";
  if (/^(?:n\/?a|none|null|unknown|untitled|no (?:title|description)(?: available)?)$/i.test(text)) return "";
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  const boundary = chars.lastIndexOf(" ", limit - 1);
  return chars.slice(0, boundary > 0 ? boundary : limit - 1).join("") + "…";
}

function deriveTitle(summary: string, topics: readonly string[] = []): string {
  const topic = preview(topics.at(-1) ?? "", MAX_TITLE_CHARS);
  if (topic) return topic;
  const text = plainText(summary);
  const sentence = text.match(/^.{25,119}?[.!?](?=\s|$)/u)?.[0];
  return preview(Array.from(text).length > MAX_TITLE_CHARS && sentence ? sentence : text, MAX_TITLE_CHARS);
}

function mergeStringLists(primary: readonly string[], secondary: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...primary, ...secondary]) {
    const value = raw.trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function cleanSourceLabel(rawLabel: string | undefined): string {
  if (!rawLabel) return "";
  let cleaned = cleanWikitext(rawLabel);
  if (cleaned.startsWith("(") && cleaned.endsWith(")")) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

/**
 * Merge two observations sharing a canonical cited article URL.
 */
export function mergeEventItems(prior: CurrentEventItem, incoming: CurrentEventItem): CurrentEventItem {
  const keepPriorPrimary = prior.date <= incoming.date;
  const primary = keepPriorPrimary ? prior : incoming;
  const secondary = keepPriorPrimary ? incoming : prior;

  let summary = primary.summary;
  if (secondary.summary && !primary.summary.includes(secondary.summary)) {
    summary = primary.summary ? `${primary.summary} ${secondary.summary}` : secondary.summary;
  }

  const updatedAt =
    prior.updatedAt && incoming.updatedAt
      ? prior.updatedAt >= incoming.updatedAt
        ? prior.updatedAt
        : incoming.updatedAt
      : (prior.updatedAt ?? incoming.updatedAt);

  const topics = mergeStringLists(primary.topics, secondary.topics);

  return {
    ...primary,
    title: deriveTitle(summary, topics),
    summary,
    updatedAt,
    topics,
    sources: mergeStringLists(primary.sources, secondary.sources),
  };
}

interface BulletLine {
  depth: number;
  body: string;
  category: string;
}

/**
 * Parse one Portal:Current events daily page wikitext into per-citation event documents.
 */
export function parseDayWikitext(
  dateIso: string,
  wikipediaPath: string,
  revisionId: number | null,
  updatedAt: string | null,
  wikitext: string,
): CurrentEventItem[] {
  const lines = wikitext.replace(/\r\n?/g, "\n").split("\n");
  let currentCategory = "General";
  const entries: BulletLine[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("<!--")) continue;

    const boldCategory = line.match(/^'''([^']+)'''\s*$/);
    if (boldCategory) {
      const cleaned = cleanWikitext(boldCategory[1]!);
      if (cleaned) currentCategory = cleaned;
      continue;
    }

    const defCategory = line.match(/^;\s*(.+)$/);
    if (defCategory) {
      const cleaned = cleanWikitext(defCategory[1]!);
      if (cleaned) currentCategory = cleaned;
      continue;
    }

    const bullet = line.match(/^(\*+)\s*(.*)$/);
    if (bullet) {
      entries.push({
        depth: bullet[1]!.length,
        body: bullet[2]!,
        category: currentCategory,
      });
    }
  }

  const byUrl = new Map<string, CurrentEventItem>();
  const topicStack: string[] = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    topicStack.length = Math.max(0, entry.depth - 1);

    const citations: { url: string; source: string }[] = [];
    const bodyWithoutLinks = entry.body.replace(
      /\[(https?:\/\/[^\s\]]+)(?:\s+([^\]]*))?\]/g,
      (_, rawUrl: string, rawLabel?: string) => {
        const canonical = canonicalizeUrl(rawUrl);
        if (canonical) {
          citations.push({ url: canonical, source: cleanSourceLabel(rawLabel) });
        }
        return " ";
      },
    );

    const nextEntry = entries[i + 1];
    const hasChildBullets =
      nextEntry !== undefined &&
      nextEntry.category === entry.category &&
      nextEntry.depth > entry.depth;

    const cleanedText = cleanWikitext(bodyWithoutLinks);
    if (hasChildBullets && citations.length === 0) {
      if (cleanedText) {
        topicStack[entry.depth - 1] = cleanedText;
      }
      continue;
    }

    if (citations.length === 0 || !cleanedText) continue;

    const primaryUrl = citations[0]!.url;
    const sources = mergeStringLists(
      citations.map((c) => c.source),
      [],
    );
    const topics = mergeStringLists(
      topicStack.filter((topic): topic is string => Boolean(topic)),
      [],
    );

    const item: CurrentEventItem = {
      url: primaryUrl,
      title: deriveTitle(cleanedText, topics),
      summary: cleanedText,
      date: dateIso,
      updatedAt,
      category: entry.category,
      topics,
      sources,
      wikipediaPath,
      revisionId,
    };

    const existing = byUrl.get(primaryUrl);
    byUrl.set(primaryUrl, existing ? mergeEventItems(existing, item) : item);
  }

  return [...byUrl.values()];
}

export function metadataCounts() {
  return {
    title: { native: 0, derived: 0, missing: 0 },
    description: { native: 0, derived: 0, missing: 0 },
  };
}

export function toDocument(item: CurrentEventItem, counts = metadataCounts()) {
  // Recompute from the source, including days cached with older title rules.
  const topic = preview(item.topics.at(-1) ?? "", MAX_TITLE_CHARS);
  const title = topic || deriveTitle(item.summary) || preview(item.title);
  const summary = preview(item.summary);
  const nativeDescription = summary && summary.toLowerCase() !== title.toLowerCase();
  const description = nativeDescription ? summary : preview([
    item.category === "General" ? "Current events" : item.category,
    item.date, new URL(item.url).hostname, ...item.sources,
  ].join(" · "));
  counts.title[!title ? "missing" : topic ? "native" : "derived"]++;
  const duplicate = description.toLowerCase() === title.toLowerCase();
  counts.description[!description || duplicate ? "missing" : nativeDescription ? "native" : "derived"]++;
  if (!title || !description || duplicate) {
    console.error(JSON.stringify({ metadata: counts }));
    throw new Error("Missing event metadata for " + item.url + " after checking topics, summary, category, date and sources");
  }
  const meta = {
    title,
    description,
    date: item.date,
    ...(item.updatedAt && { updated_at: item.updatedAt }),
    category: item.category,
    ...(item.topics.length && { topics: item.topics }),
    ...(item.sources.length && { sources: item.sources }),
    wikipedia_path: item.wikipediaPath,
  };

  const keepSummary = item.summary !== description && item.summary !== title;

  return {
    url: item.url,
    meta,
    ...(keepSummary && { body: { filetype: "txt", data_type: "text/plain", data: item.summary } }),
  };
}

export interface Day {
  date: string;
  revision: number;
}

export function portalDate(title: string): string | undefined {
  const match = /^Portal:Current events\/(\d{4}) ([A-Za-z]+) (\d{1,2})$/.exec(title);
  if (!match) return;
  const month = MONTH_NAMES.findIndex(name => name === match[2]);
  const date = new Date(Date.UTC(Number(match[1]), month, Number(match[3])));
  if (formatPortalDayTitle(date) === title) return formatUtcDateIso(date);
}

interface WikiPage {
  title: string;
  missing?: boolean;
  lastrevid?: number;
  revisions?: { revid: number; timestamp: string; slots: { main: { content: string } } }[];
}

interface WikiResponse {
  error?: { code: string; info: string };
  continue?: Record<string, string>;
  query?: { pages?: WikiPage[] };
}

async function query(params: Record<string, string>) {
  const search = new URLSearchParams({
    action: "query", format: "json", formatversion: "2", maxlag: "5", ...params,
  });
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`${API_ENDPOINT}?${search}`, {
      headers: { "user-agent": USER_AGENT, accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    const data: WikiResponse | undefined = response.ok ? await response.json() : undefined;
    if (!response.ok) await response.body?.cancel();
    const error = data?.error;
    if (attempt < 3 && (response.status === 429 || response.status >= 500 ||
        error?.code === "maxlag" || error?.code === "ratelimited")) {
      const delay = Math.max(5 * 2 ** attempt, Number(response.headers.get("retry-after")) || 0);
      console.error(`Wikipedia busy, retrying in ${delay}s`);
      await Bun.sleep(delay * 1000);
      continue;
    }
    if (!response.ok) throw new Error(`Wikipedia API HTTP ${response.status}`);
    if (error) throw new Error(`Wikipedia API ${error.code}: ${error.info}`);
    const pages = data?.query?.pages;
    if (!Array.isArray(pages)) throw new Error("Incomplete Wikipedia response");
    return { pages, next: data?.continue };
  }
}

// MediaWiki orders titles alphabetically. Collect the entire listing before
// deciding which days disappeared or advancing the chronological cursor.
export async function discoverDays(today = formatUtcDateIso(new Date())): Promise<Day[]> {
  const days = new Map<string, number>();
  let next: Record<string, string> | undefined;
  do {
    const page = await query({
      generator: "allpages", gapnamespace: "100", gapprefix: "Current events/",
      gaplimit: "500", prop: "info", ...next,
    });
    for (const { title, lastrevid } of page.pages) {
      const date = portalDate(title);
      if (!date || date > today) continue;
      if (!lastrevid || !Number.isSafeInteger(lastrevid) || days.has(date)) {
        throw new Error(`Invalid or duplicate revision for ${title}`);
      }
      days.set(date, lastrevid);
    }
    if (page.next && (!page.next.gapcontinue || page.next.gapcontinue === next?.gapcontinue)) {
      throw new Error("Wikipedia listing did not advance");
    }
    next = page.next;
    if (next) await Bun.sleep(1000);
  } while (next);
  if (!days.size) throw new Error("No Current Events archive pages found");
  return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, revision]) => ({ date, revision }));
}

// A missing list entry alone is not proof of deletion. Pages may move
// during pagination, or an upstream response might be incomplete.
export async function confirmRemovals(previous: Day[], current: Day[]) {
  const present = new Set(current.map(day => day.date));
  const absent = previous.filter(day => !present.has(day.date));
  for (let i = 0; i < absent.length; i += QUERY_BATCH_SIZE) {
    const titles = absent.slice(i, i + QUERY_BATCH_SIZE)
      .map(day => formatPortalDayTitle(new Date(day.date)));
    const { pages } = await query({ prop: "info", titles: titles.join("|") });
    const missing = new Set(pages.filter(page => page.missing).map(page => page.title));
    for (const title of titles) {
      if (!missing.has(title)) throw new Error(`Cannot confirm removal of ${title}`);
    }
  }
}

export async function* fetchDays(days: Day[]) {
  for (let i = 0; i < days.length; i += QUERY_BATCH_SIZE) {
    if (i) await Bun.sleep(1000);
    const batch = days.slice(i, i + QUERY_BATCH_SIZE);
    const { pages } = await query({
      revids: batch.map(day => day.revision).join("|"),
      prop: "revisions", rvprop: "ids|timestamp|content", rvslots: "main",
    });
    const byDate = new Map(pages.map(page => [portalDate(page.title), page]));
    for (const day of batch) {
      const rev = byDate.get(day.date)?.revisions?.[0];
      const text = rev?.slots?.main?.content;
      if (!rev || rev.revid !== day.revision || !rev.timestamp || typeof text !== "string") {
        throw new Error(`Missing or changed Wikipedia revision ${day.revision} for ${day.date}`);
      }
      yield { day, items: parseDayWikitext(day.date, portalDayPath(day.date), rev.revid, rev.timestamp, text) };
    }
  }
}
