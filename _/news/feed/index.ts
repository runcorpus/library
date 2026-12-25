import { resolve } from "node:path";
import { parseFeed, type AtomFeed, type RssFeed } from "feedsmith";

export const FEED_CATEGORIES = [
  "general",
  "local",
  "business",
  "tech",
  "science",
  "health",
  "sports",
  "gaming",
  "entertainment",
  "travel",
  "automotive",
  "education",
  "lifestyle",
] as const;

export type FeedCategory = (typeof FEED_CATEGORIES)[number];

export interface FeedSource {
  id: string;
  name: string;
  category: FeedCategory;
  url: string;
}

export interface FeedItem {
  url: string;
  guid: string;
  feedId: string;
  source: string;
  publisher: string | null;
  category: FeedSource["category"];
  title: string;
  summary: string;
  content: string;
  caption: string;
  authors: string[];
  tags: string[];
  publishedAt: string | null;
  // A feed timestamp can describe a topic or another event in the record's lifecycle.
  dateKind?: "topic" | "unspecified";
  updatedAt: string | null;
  firstSeenAt: string;
}

export interface FetchFeedOptions {
  etag?: string | null;
  lastModified?: string | null;
  now?: Date;
}

export type FetchFeedResult =
  | {
      status: "not_modified";
      source: FeedSource;
      etag: string | null;
      lastModified: string | null;
      ms: number;
    }
  | {
      status: "ok";
      source: FeedSource;
      format: "rss" | "atom" | "sitemap" | "json";
      etag: string | null;
      lastModified: string | null;
      ms: number;
      items: FeedItem[];
    };

export const DEFAULT_FEEDS_PATH = resolve(import.meta.dir, "../feeds.yaml");

const FEED_ENTRY_KEYS = ["category", "id", "name", "url"] as const;
const FEED_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const FEED_CATEGORY_SET = new Set<string>(FEED_CATEGORIES);

function isFeedCategory(value: string): value is FeedCategory {
  return FEED_CATEGORY_SET.has(value);
}

/**
 * Parse and strictly validate a YAML feed registry list.
 */
export function parseFeedsYaml(raw: string): FeedSource[] {
  const parsed = Bun.YAML.parse(raw);
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("feeds.yaml must contain a non-empty YAML list");
  }

  const seenIds = new Set<string>();
  const seenUrls = new Set<string>();
  const feeds: FeedSource[] = [];

  for (let i = 0; i < parsed.length; i++) {
    const entry = parsed[i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`Feed entry ${i} must be an object`);
    }
    const record = entry as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    if (
      keys.length !== FEED_ENTRY_KEYS.length ||
      keys.some((key, index) => key !== FEED_ENTRY_KEYS[index])
    ) {
      throw new Error(`Feed entry ${i} must have exact keys: ${FEED_ENTRY_KEYS.join(", ")}`);
    }

    const id = typeof record.id === "string" ? record.id.trim() : "";
    if (!FEED_ID_PATTERN.test(id)) {
      throw new Error(`Feed entry ${i} has invalid id: ${String(record.id)}`);
    }
    if (seenIds.has(id)) {
      throw new Error(`Duplicate feed id: ${id}`);
    }
    seenIds.add(id);

    const name = typeof record.name === "string" ? record.name.trim() : "";
    if (!name) {
      throw new Error(`Feed ${id} must have a non-empty name`);
    }

    const category = typeof record.category === "string" ? record.category.trim() : "";
    if (!isFeedCategory(category)) {
      throw new Error(`Feed ${id} has invalid category: ${String(record.category)}`);
    }

    const rawUrl = typeof record.url === "string" ? record.url.trim() : "";
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      throw new Error(`Feed ${id} has invalid URL: ${String(record.url)}`);
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error(`Feed ${id} must use http or https URL: ${rawUrl}`);
    }
    if (seenUrls.has(parsedUrl.href)) {
      throw new Error(`Duplicate feed URL: ${parsedUrl.href}`);
    }
    seenUrls.add(parsedUrl.href);

    feeds.push({ id, name, category, url: parsedUrl.href });
  }

  return feeds;
}

export async function loadFeeds(path = DEFAULT_FEEDS_PATH): Promise<FeedSource[]> {
  return parseFeedsYaml(await Bun.file(path).text());
}

const TRACKING_PARAMS = new Set([
  "fbclid", "gclid", "mc_cid", "mc_eid", "ref", "source", "guccounter", "guce_referrer", "guce_referrer_sig",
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

const SHOPPING_PATH_PATTERN =
  /^\/(?:cnn-underscored|select\/shopping|nbc-select|wirecutter|story\/shopping|shopping\/deals|vetted|forbes-vetted)(?:\/|$)|\/shopping\/deals(?:\/|$)/i;

export function isShoppingSitemapUrl(url: string): boolean {
  try {
    return SHOPPING_PATH_PATTERN.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

export const URL_VERSION = "2";
export type UrlVersion = "1" | typeof URL_VERSION;

// Only these publisher-specific values identify the RSS copy of an article.
function isRssTracking(host: string, key: string, value: string): boolean {
  switch (host.replace(/^www\./, "")) {
    case "bbc.com":
    case "bbc.co.uk":
      return (key === "at_medium" || key === "at_campaign") && value.toLowerCase() === "rss";
    case "aljazeera.com":
      return key === "traffic_source" && value === "rss";
    case "ft.com":
      return key === "syn-25a6b1a6" && value === "1";
    case "marketwatch.com":
      return key === "mod" && value === "mw_rss_topstories";
    default:
      return false;
  }
}

export function canonicalizeUrl(raw: string, version: UrlVersion = URL_VERSION): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    if (
      (host === "www.bbc.co.uk" || host === "bbc.co.uk" || host === "bbc.com") &&
      (parsed.pathname.startsWith("/news") || parsed.pathname.startsWith("/sport"))
    ) {
      parsed.hostname = "www.bbc.com";
    } else if (host === "abcnews.go.com") {
      parsed.hostname = "abcnews.com";
    }
    if (parsed.pathname.length > 1) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    }
    parsed.hash = "";
    for (const [key, value] of [...parsed.searchParams]) {
      const lower = key.toLowerCase();
      if (lower.startsWith("utm_") || TRACKING_PARAMS.has(lower)) {
        parsed.searchParams.delete(key);
      } else if (version === "2" && isRssTracking(host, key, value)) {
        parsed.searchParams.delete(key, value);
      }
    }
    return parsed.href;
  } catch {
    return null;
  }
}

export function toRfc3339(raw: string | undefined): string | null {
  if (!raw?.trim()) return null;
  const ms = Date.parse(raw.trim());
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

export function stripHtml(raw: string | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&([a-z]+);/gi, (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match)
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/\s+/g, " ")
    .trim();
}

function uniqueStrings(values: (string | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const value = stripHtml(raw);
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function extractRssItems(source: FeedSource, feed: RssFeed.Feed<string>, seenAt: string): FeedItem[] {
  const out: FeedItem[] = [];
  for (const item of feed.items ?? []) {
    const rawLink = item.link ?? (item.guid?.isPermaLink !== false ? item.guid?.value : undefined);
    const url = rawLink ? canonicalizeUrl(rawLink) : null;
    const title = stripHtml(item.title);
    if (!url) continue;
    let summary = stripHtml(item.description);
    let contentHtml = item.content?.encoded;
    if (source.id === "propublica") {
      // The feed repeats its attribution footer as the description and opens with a photo.
      contentHtml = contentHtml?.replace(/<figcaption\b[^>]*>[\s\S]*?<\/figcaption>/gi, " ");
      if (item.description && /^The post .+ appeared first on ProPublica\s*\.$/i.test(summary)) {
        contentHtml = contentHtml?.replace(item.description, "");
        summary = "";
      }
    }
    const content = stripHtml(contentHtml);
    const caption = stripHtml(item.media?.description?.value);
    const authors = uniqueStrings([
      ...(item.authors?.map((author) => author.name) ?? []),
      ...(item.dc?.creators ?? []),
    ]);
    const tags = uniqueStrings(item.categories?.map((cat) => cat.name) ?? []);
    const publisher = uniqueStrings(item.dc?.publishers ?? []).find(
      (name) => name.toLowerCase() !== source.name.toLowerCase(),
    ) ?? null;
    const modified = Array.isArray(item.dcterms?.modified) ? item.dcterms.modified[0] : item.dcterms?.modified;
    const publishedAt = toRfc3339(item.pubDate) ?? toRfc3339(item.atom?.published);
    const feedDate = publishedAt ?? toRfc3339(item.dc?.dates?.[0]);
    const updatedAt = toRfc3339(item.atom?.updated ?? modified);
    out.push({
      url,
      guid: item.guid?.value?.trim() || url,
      feedId: source.id,
      source: source.name,
      publisher,
      category: source.category,
      title,
      summary,
      content,
      caption,
      authors,
      tags,
      publishedAt: feedDate,
      dateKind: !publishedAt && feedDate ? "unspecified" : undefined,
      updatedAt,
      firstSeenAt: seenAt,
    });
  }
  return out;
}

function extractAtomItems(source: FeedSource, feed: AtomFeed.Feed<string>, seenAt: string): FeedItem[] {
  const out: FeedItem[] = [];
  for (const entry of feed.entries ?? []) {
    const alt = entry.links?.find((link) => !link.rel || link.rel === "alternate") ?? entry.links?.[0];
    const url = alt?.href ? canonicalizeUrl(alt.href) : null;
    const title = stripHtml(entry.title?.value);
    if (!url) continue;
    const summary = stripHtml(entry.summary?.value);
    const content = stripHtml(entry.content?.value);
    const caption = stripHtml(entry.media?.description?.value);
    const authors = uniqueStrings([
      ...(entry.authors?.map((author) => author.name) ?? []),
      ...(entry.dc?.creators ?? []),
    ]);
    const tags = uniqueStrings(entry.categories?.map((cat) => cat.label ?? cat.term) ?? []);
    const publisher = uniqueStrings(entry.dc?.publishers ?? []).find(
      (name) => name.toLowerCase() !== source.name.toLowerCase(),
    ) ?? null;
    const publishedAt = toRfc3339(entry.published);
    const updatedAt = toRfc3339(entry.updated);
    out.push({
      url,
      guid: entry.id?.trim() || url,
      feedId: source.id,
      source: source.name,
      publisher,
      category: source.category,
      title,
      summary,
      content,
      caption,
      authors,
      tags,
      publishedAt,
      updatedAt,
      firstSeenAt: seenAt,
    });
  }
  return out;
}

const GOOGLE_TRENDS_NS = "https://trends.google.com/trending/rss";

function unwrapXmlText(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  const cdata = trimmed.match(/^<!\[CDATA\[([\s\S]*)\]\]>$/);
  if (cdata) return cdata[1]!.trim();
  return trimmed
    .replace(
      /&(?:(amp|lt|gt|quot|apos)|#(\d+)|#x([0-9a-f]+));/gi,
      (match, named?: string, dec?: string, hex?: string) => {
        if (named) return NAMED_ENTITIES[named.toLowerCase()] ?? match;
        if (dec) return String.fromCodePoint(Number(dec));
        if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
        return match;
      },
    )
    .trim();
}

function readXmlTag(block: string, tagName: string): string | undefined {
  const match = block.match(new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`));
  return match?.[1];
}

function readPrefixedXmlTag(block: string, localName: string): string | undefined {
  const match = block.match(
    new RegExp(`<(?:[A-Za-z0-9_-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_-]+:)?${localName}>`),
  );
  return match?.[1];
}

export function isNewsSitemap(xml: string): boolean {
  return (
    xml.includes("<urlset") &&
    (xml.includes("sitemap-news") || /<(?:[A-Za-z0-9_-]+:)?news(?:\s[^>]*)?>/.test(xml))
  );
}

/**
 * Extract articles from a Google News Sitemap `<urlset>` XML payload.
 */
export function extractNewsSitemapItems(source: FeedSource, xml: string, seenAt: string): FeedItem[] {
  const byUrl = new Map<string, FeedItem>();
  for (const urlMatch of xml.matchAll(/<url(?:\s[^>]*)?>([\s\S]*?)<\/url>/g)) {
    const urlXml = urlMatch[1]!;
    const rawUrl = unwrapXmlText(readXmlTag(urlXml, "loc"));
    const url = rawUrl ? canonicalizeUrl(rawUrl) : null;
    if (!url || isShoppingSitemapUrl(url)) continue;

    const newsBlock = urlXml.match(
      /<(?:[A-Za-z0-9_-]+:)?news(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?news>/,
    )?.[1];
    if (!newsBlock) continue;

    const language = stripHtml(unwrapXmlText(readPrefixedXmlTag(newsBlock, "language"))).toLowerCase();
    if (language && !language.startsWith("en")) continue;

    const title = stripHtml(unwrapXmlText(readPrefixedXmlTag(newsBlock, "title")));

    const publishedAt = toRfc3339(unwrapXmlText(readPrefixedXmlTag(newsBlock, "publication_date")));
    const lastmod = toRfc3339(unwrapXmlText(readXmlTag(urlXml, "lastmod")));
    const updatedAt = lastmod && lastmod !== publishedAt ? lastmod : null;

    const rawPublisher = stripHtml(unwrapXmlText(readPrefixedXmlTag(newsBlock, "name")));
    const publisher =
      rawPublisher && rawPublisher.toLowerCase() !== source.name.toLowerCase() ? rawPublisher : null;

    const keywords = unwrapXmlText(readPrefixedXmlTag(newsBlock, "keywords"));
    const stockTickers = unwrapXmlText(readPrefixedXmlTag(newsBlock, "stock_tickers"));
    const tags = uniqueStrings([
      ...(keywords ? keywords.split(",") : []),
      ...(stockTickers ? stockTickers.split(",") : []),
    ]);

    const imageBlock = urlXml.match(
      /<(?:[A-Za-z0-9_-]+:)?image(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?image>/,
    )?.[1];
    const rawCaption = imageBlock ? stripHtml(unwrapXmlText(readPrefixedXmlTag(imageBlock, "caption"))) : "";
    const caption = rawCaption && rawCaption.toLowerCase() !== title.toLowerCase() ? rawCaption : "";

    const existing = byUrl.get(url);
    if (existing) {
      if (!existing.title) existing.title = title;
      existing.tags = uniqueStrings([...existing.tags, ...tags]);
      if (!existing.publishedAt && publishedAt) existing.publishedAt = publishedAt;
      if (!existing.caption && caption) existing.caption = caption;
      if (!existing.updatedAt && updatedAt) existing.updatedAt = updatedAt;
      continue;
    }

    byUrl.set(url, {
      url,
      guid: url,
      feedId: source.id,
      source: source.name,
      publisher,
      category: source.category,
      title,
      summary: "",
      content: "",
      caption,
      authors: [],
      tags,
      publishedAt,
      updatedAt,
      firstSeenAt: seenAt,
    });
  }
  return [...byUrl.values()];
}

export function isGoogleTrendsFeed(xml: string): boolean {
  return (
    xml.includes(`xmlns:ht="${GOOGLE_TRENDS_NS}"`) ||
    xml.includes(`xmlns:ht='${GOOGLE_TRENDS_NS}'`)
  );
}

/**
 * Extract underlying publisher articles from Google Trends RSS `<ht:news_item>` entries.
 */
export function extractGoogleTrendsItems(source: FeedSource, xml: string, seenAt: string): FeedItem[] {
  const byUrl = new Map<string, FeedItem>();
  for (const itemMatch of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/g)) {
    const itemXml = itemMatch[1]!;
    const topic = stripHtml(unwrapXmlText(readXmlTag(itemXml, "title")));
    const publishedAt = toRfc3339(unwrapXmlText(readXmlTag(itemXml, "pubDate")));

    for (const newsMatch of itemXml.matchAll(/<ht:news_item(?:\s[^>]*)?>([\s\S]*?)<\/ht:news_item>/g)) {
      const newsXml = newsMatch[1]!;
      const rawUrl = unwrapXmlText(readXmlTag(newsXml, "ht:news_item_url"));
      const url = rawUrl ? canonicalizeUrl(rawUrl) : null;
      const title = stripHtml(unwrapXmlText(readXmlTag(newsXml, "ht:news_item_title")));
      if (!url) continue;

      const summary = stripHtml(unwrapXmlText(readXmlTag(newsXml, "ht:news_item_snippet")));
      const rawPublisher = stripHtml(unwrapXmlText(readXmlTag(newsXml, "ht:news_item_source")));
      const publisher =
        rawPublisher && rawPublisher.toLowerCase() !== source.name.toLowerCase() ? rawPublisher : null;

      const existing = byUrl.get(url);
      if (existing) {
        if (!existing.title) existing.title = title;
        existing.tags = uniqueStrings([...existing.tags, topic]);
        if (!existing.summary && summary) existing.summary = summary;
        continue;
      }

      byUrl.set(url, {
        url,
        guid: url,
        feedId: source.id,
        source: source.name,
        publisher,
        category: source.category,
        title,
        summary,
        content: "",
        caption: "",
        authors: [],
        tags: uniqueStrings([topic]),
        publishedAt,
        dateKind: "topic",
        updatedAt: null,
        firstSeenAt: seenAt,
      });
    }
  }
  return [...byUrl.values()];
}

const BOILERPLATE_SUMMARY_PATTERNS = [
  /^comments$/i,
  /^Article URL:\s*https?:\/\/\S+\s+Comments URL:\s*https?:\/\//i,
];

/**
 * Drop empty or non-abstract link boilerplate (e.g. Lobsters "Comments" and HN link stubs).
 */
export function usableSummary(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (BOILERPLATE_SUMMARY_PATTERNS.some((pattern) => pattern.test(trimmed))) return "";
  return trimmed;
}

function preview(value: string) {
  const text = value.replace(/<\/?[a-z][^>]*>/gi, " ").replace(/\s+/gu, " ").trim();
  if (!/[\p{L}\p{N}]/u.test(text) || /^(?:\d+|https?:\/\/\S+)$/i.test(text)) return "";
  if (/^(?:n\/?a|none|null|unknown|untitled|no (?:title|description)(?: available)?)$/i.test(text)) return "";
  if (text.length <= 255) return text;
  const chars = Array.from(text.slice(0, 512));
  if (chars.length <= 255) return text;
  const boundary = chars.lastIndexOf(" ", 254);
  return chars.slice(0, boundary > 0 ? boundary : 254).join("") + "…";
}

export function metadataCounts() {
  return {
    title: { native: 0, derived: 0, missing: 0 },
    description: { native: 0, derived: 0, missing: 0 },
  };
}

export function publicationDate(item: FeedItem): string | null {
  // Archived Google Trends rows predate dateKind.
  if (item.dateKind || item.feedId.startsWith("google-trends-")) return null;
  return item.publishedAt;
}

export class MissingNewsMetadata extends Error {}

// The quality report uses this same selection without adding diagnostic fields to public metadata.
export function selectDescription(item: FeedItem) {
  const summary = usableSummary(item.summary);
  const content = usableSummary(item.content);
  const nativeTitle = preview(item.title);
  const title = nativeTitle || preview(summary) || preview(content)
    || preview(item.tags.join(", "));
  const distinct = (value: string) => {
    const candidate = preview(value);
    return candidate.toLowerCase() === title.toLowerCase() ? "" : candidate;
  };
  const fromSummary = distinct(summary);
  let description = fromSummary || distinct(content);
  let usedTopics = false;
  const origin = fromSummary ? "summary" : description ? "content" : "fallback";
  if (!description) {
    const outlet = item.publisher || item.source;
    const topics = item.tags.filter(tag => distinct(tag)).slice(0, 5);
    usedTopics = topics.length > 0;
    const section = item.category === "general" ? "News" : item.category[0]!.toUpperCase() + item.category.slice(1);
    const key = (name: string) => name.replace(/\s+/gu, "").toLowerCase();
    const authors = item.authors.filter(name => key(name) !== key(outlet));
    const context = [topics.join(", ") || section, outlet, authors.join(", "), item.publishedAt?.slice(0, 10)];
    description = distinct(context.filter(Boolean).join(" · "));
  }
  return { title, nativeTitle, description, origin, usedTopics, summary, content } as const;
}

export function toDocument(item: FeedItem, counts = metadataCounts()) {
  const { title, nativeTitle, description, origin, summary, content } = selectDescription(item);
  const published = publicationDate(item);
  counts.title[!title ? "missing" : nativeTitle ? "native" : "derived"]++;
  counts.description[!description ? "missing" : origin === "summary" ? "native" : "derived"]++;
  if (!title || !description) {
    const missing = [!title && "title", !description && "description"].filter(Boolean);
    throw new MissingNewsMetadata(`Missing ${missing.join(" and ")} after checking headline, summary, content and feed details`);
  }
  const meta = {
    title,
    description,
    ...(item.publishedAt && { date: item.publishedAt }),
    ...(published && { published_date: published }),
    ...(item.updatedAt && { updated_at: item.updatedAt }),
    first_seen_at: item.firstSeenAt,
    source: item.source,
    ...(item.publisher && { publisher: item.publisher }),
    category: item.category,
    ...(item.authors.length && { authors: item.authors }),
    ...(item.tags.length && { tags: item.tags }),
  };

  const sections: string[] = [];
  if (summary && summary !== description && summary !== title && !content.includes(summary)) sections.push(summary);
  if (content && content !== description && content !== title) sections.push(content);

  return {
    url: item.url,
    meta,
    ...(sections.length > 0 && { body: { filetype: "txt", data_type: "text/plain", data: sections.join("\n") } }),
  };
}

export class FeedHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly retryAfterSeconds: number | null,
    message: string,
  ) {
    super(message);
  }
}

function parseRetryAfter(header: string | null): number | null {
  if (!header?.trim()) return null;
  if (/^\d+$/.test(header.trim())) return Number(header.trim());
  const ms = Date.parse(header.trim());
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.ceil((ms - Date.now()) / 1000));
}

// Normalize JSON feeds before applying the same mapping as native RSS.
function extractJsonFeed(source: FeedSource, raw: string, seenAt: string): FeedItem[] {
  const { hostname: host, pathname } = new URL(source.url);
  const data = JSON.parse(raw);
  let items: RssFeed.Item<string>[];
  if (host === "api.rss2json.com") {
    type Entry = {
      link: string;
      title: string;
      pubDate: string;
      description?: string;
      content?: string;
      author?: string;
      categories?: string[];
    };
    if (data.status !== "ok" || !Array.isArray(data.items)) throw new Error("Invalid rss2json response");
    items = data.items.map((entry: Entry) => ({
      link: entry.link,
      title: entry.title,
      // rss2json returns UTC timestamps without the offset.
      pubDate: entry.pubDate?.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/, "$1T$2Z"),
      description: entry.description,
      content: entry.content ? { encoded: entry.content } : undefined,
      authors: entry.author ? [{ name: entry.author }] : [],
      categories: entry.categories?.map(name => ({ name })),
    }));
  } else if (host === "public-api.wordpress.com") {
    type Post = { URL: string; title: string; date: string; excerpt: string };
    if (!Array.isArray(data.posts)) throw new Error("Invalid WordPress posts response");
    const posts: Post[] = data.posts;
    // CalMatters publishes its Spanish edition in the same feed.
    const selected = source.id === "calmatters"
      ? posts.filter(post => !new URL(post.URL).pathname.startsWith("/calmatters-en-espanol/"))
      : posts;
    items = selected.map(post => ({
      link: post.URL,
      title: post.title,
      pubDate: post.date,
      description: post.excerpt,
    }));
  } else if (pathname === "/wp-json/wp/v2/posts") {
    type Post = {
      link: string;
      title: { rendered: string };
      excerpt: { rendered: string };
      date_gmt: string;
    };
    if (!Array.isArray(data)) throw new Error("Invalid WordPress REST posts response");
    items = data.map((post: Post) => ({
      link: post.link,
      title: post.title.rendered,
      description: post.excerpt.rendered,
      // WordPress REST exposes date_gmt as a UTC timestamp without the suffix.
      pubDate: post.date_gmt + "Z",
    }));
  } else {
    throw new Error(`Unsupported JSON feed: ${source.id}`);
  }
  const articles = extractRssItems(source, { items }, seenAt);
  if (articles.length !== items.length) throw new Error(`Invalid article URL in ${source.id}`);
  return articles;
}

export async function fetchFeed(source: FeedSource, options: FetchFeedOptions = {}): Promise<FetchFeedResult> {
  const started = performance.now();
  const seenAt = (options.now ?? new Date()).toISOString();
  const headers: Record<string, string> = {
    "user-agent": "Corpus/0.1 (+https://runcorpus.com/library/_/news)",
    accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.1",
  };
  if (options.etag) headers["if-none-match"] = options.etag;
  if (options.lastModified) headers["if-modified-since"] = options.lastModified;

  const response = await fetch(source.url, {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  const ms = Math.round(performance.now() - started);
  const etag = response.headers.get("etag") ?? options.etag ?? null;
  const lastModified = response.headers.get("last-modified") ?? options.lastModified ?? null;

  if (response.status === 304) {
    await response.body?.cancel();
    return { status: "not_modified", source, etag, lastModified, ms };
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new FeedHttpError(
      response.status,
      parseRetryAfter(response.headers.get("retry-after")),
      `HTTP ${response.status} ${response.statusText}`,
    );
  }
  const rawBytes = new Uint8Array(await response.arrayBuffer());
  const isGzip = rawBytes.length >= 2 && rawBytes[0] === 0x1f && rawBytes[1] === 0x8b;
  const text = new TextDecoder().decode(isGzip ? Bun.gunzipSync(rawBytes) : rawBytes);
  if (/^\s*(?:\{|\[)/.test(text)) {
    const items = extractJsonFeed(source, text, seenAt);
    return { status: "ok", source, format: "json", etag, lastModified, ms, items };
  }
  if (isNewsSitemap(text)) {
    return {
      status: "ok",
      source,
      format: "sitemap",
      etag,
      lastModified,
      ms,
      items: extractNewsSitemapItems(source, text, seenAt),
    };
  }
  const parsed = parseFeed(text);
  let items: FeedItem[];
  if (parsed.format === "rss") {
    items = isGoogleTrendsFeed(text)
      ? extractGoogleTrendsItems(source, text, seenAt)
      : extractRssItems(source, parsed.feed, seenAt);
  } else if (parsed.format === "atom") {
    items = extractAtomItems(source, parsed.feed, seenAt);
  } else {
    throw new Error(`Unsupported feed format: ${parsed.format}`);
  }
  return { status: "ok", source, format: parsed.format, etag, lastModified, ms, items };
}
