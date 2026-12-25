import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareWindow } from "../stream";
import {
  canonicalizeUrl,
  extractGoogleTrendsItems,
  extractNewsSitemapItems,
  isGoogleTrendsFeed,
  isNewsSitemap,
  loadFeeds,
  parseFeedsYaml,
  toDocument,
  type FeedItem,
} from "./index";
import { mergeFeedItems, pruneOldDays, readFeedState, readWindow, upsertFeedItems, writeFeedState } from "./poll";

function makeItem(overrides: Partial<FeedItem> = {}): FeedItem {
  return {
    url: "https://example.com/story-1",
    guid: "guid-1",
    feedId: "nyt",
    source: "The New York Times",
    publisher: null,
    category: "general",
    title: "Headline",
    summary: "Lead paragraph.",
    content: "",
    caption: "",
    authors: ["Jane Doe"],
    tags: ["Economy", "Markets"],
    publishedAt: "2026-11-24T12:00:00.000Z",
    updatedAt: null,
    firstSeenAt: "2026-11-24T12:05:00.000Z",
    ...overrides,
  };
}

describe("feeds mapping", () => {
  test("loadFeeds validates feeds.yaml", async () => {
    const feeds = await loadFeeds();
    expect(feeds.length).toBeGreaterThan(0);
  });

  test("parseFeedsYaml rejects invalid feed entries", () => {
    expect(() =>
      parseFeedsYaml(`
- id: nyt
  name: NYT
  category: general
  url: https://example.com/a.xml
- id: nyt
  name: NYT Duplicate
  category: general
  url: https://example.com/b.xml
`),
    ).toThrow("Duplicate feed id");

    expect(() =>
      parseFeedsYaml(`
- id: a
  name: Feed A
  category: unknown
  url: https://example.com/a.xml
`),
    ).toThrow("invalid category");

    expect(() =>
      parseFeedsYaml(`
- id: a
  name: Feed A
  category: general
  url: https://example.com/a.xml
  extra: nope
`),
    ).toThrow("exact keys");
  });

  test("canonicalizeUrl strips tracking parameters, trailing slashes, and known publisher host aliases", () => {
    expect(
      canonicalizeUrl(
        "https://apnews.com/article/test?utm_source=flipboard&utm_content=Top&id=42#top",
      ),
    ).toBe("https://apnews.com/article/test?id=42");
    expect(canonicalizeUrl("https://www.bbc.co.uk/news/world-12345/")).toBe(
      "https://www.bbc.com/news/world-12345",
    );
    expect(canonicalizeUrl("https://abcnews.go.com/Politics/story/")).toBe(
      "https://abcnews.com/Politics/story",
    );
    expect(canonicalizeUrl("https://www.aljazeera.com/story?traffic_source=rss&id=42"))
      .toBe("https://www.aljazeera.com/story?id=42");
    expect(canonicalizeUrl("https://www.ft.com/content/article?syn-25a6b1a6=1"))
      .toBe("https://www.ft.com/content/article");
    expect(canonicalizeUrl("https://www.marketwatch.com/story/a?mod=mw_rss_topstories"))
      .toBe("https://www.marketwatch.com/story/a");
    for (const url of [
      "https://example.com/story?traffic_source=rss&mod=mw_rss_topstories",
      "https://www.marketwatch.com/story/a?mod=other",
      "https://www.bbc.com/news/story?at_medium=display_ad&at_campaign=other",
    ]) expect(canonicalizeUrl(url)).toBe(url);
  });

  test("toDocument keeps allowlisted meta and avoids duplicating summary inside content", () => {
    const doc = toDocument(
      makeItem({
        summary: "Lead paragraph.",
        content: "Lead paragraph. Full article body continues here.",
        caption: "Photo: Photographer",
        publisher: "Associated Press",
      }),
    );
    expect(Object.keys(doc.meta).sort()).toEqual([
      "authors",
      "category",
      "date",
      "description",
      "first_seen_at",
      "published_date",
      "publisher",
      "source",
      "tags",
      "title",
    ]);
    expect(doc.meta.published_date).toBe("2026-11-24T12:00:00.000Z");
    expect(toDocument(makeItem({ publishedAt: null, updatedAt: "2026-11-24T13:00:00.000Z" })).meta)
      .not.toHaveProperty("published_date");
    expect(toDocument(makeItem({ dateKind: "unspecified" })).meta).not.toHaveProperty("published_date");
    expect(doc.body?.filetype).toBe("txt");
    expect(doc.body?.data_type).toBe("text/plain");
    expect(doc.meta.tags).toEqual(["Economy", "Markets"]);
    expect(doc.body?.data).toBe("Lead paragraph. Full article body continues here.");
    expect(doc.body?.data).not.toContain("Jane Doe");
    expect(doc.body?.data).not.toContain("The New York Times");

    const longSummary = "🌍 news ".repeat(40).trim();
    const truncated = toDocument(makeItem({ summary: longSummary, content: "" }));
    const desc = String(truncated.meta.description);
    expect([...desc].length).toBeLessThanOrEqual(255);
    expect(desc.length).toBeGreaterThan(255);
    expect(desc.endsWith("…")).toBe(true);
    expect(desc).not.toMatch(/\s…$/);
    expect(truncated.body?.data).toBe(longSummary);
    expect(toDocument(makeItem({ summary: "A developing story…", content: "", tags: [] })).body).toBeUndefined();

    const fallbackDoc = toDocument(
      makeItem({
        summary: "Headline",
        content: "An independent summary from the article.",
      }),
    );
    expect(fallbackDoc.meta.description).toBe("An independent summary from the article.");

    const lobstersDoc = toDocument(makeItem({ summary: "Comments", content: "" }));
    expect(lobstersDoc.meta.description).toContain("Economy, Markets");
    expect(lobstersDoc.body).toBeUndefined();

    const hnDoc = toDocument(
      makeItem({
        summary: "Article URL: https://example.com/post Comments URL: https://news.ycombinator.com/item?id=1 Points: 42 # Comments: 10",
        content: "",
      }),
    );
    expect(hnDoc.meta.description).toContain("The New York Times");
    expect(hnDoc.body).toBeUndefined();
  });

  test("resuming expires by URL, keeps the cutoff, and treats late arrivals as new", async () => {
    const dir = await mkdtemp(join(tmpdir(), "news-resume-"));
    try {
      const start = new Date("2026-11-24T12:00:00Z");
      const next = new Date("2026-11-24T15:00:00Z");
      const expired = makeItem({
        url: "https://example.com/expired",
        publishedAt: null,
        firstSeenAt: "2026-11-23T14:59:59Z",
      });
      const kept = makeItem({
        publishedAt: "2026-11-23T15:00:00Z",
        firstSeenAt: "2026-11-23T15:01:00Z",
      });
      await upsertFeedItems(dir, "nyt", [expired, kept]);
      const first = await prepareWindow("today", dir, start, {});
      expect(first.expired).toEqual([]);
      expect(first.labels).toMatchObject({ window: "24h", "source.as_of": start.toISOString() });
      const weekly = await prepareWindow("thisweek", dir, start, {});
      expect(weekly.labels.window).toBe("7d");
      await upsertFeedItems(dir, "nyt", [
        makeItem({ url: "https://example.com/late", publishedAt: "2026-11-24T10:00:00Z" }),
        makeItem({ url: "https://example.com/future", publishedAt: "2026-11-24T16:00:00Z" }),
        { ...kept, title: "Corrected", updatedAt: "2026-11-24T13:00:00Z" },
      ]);

      const resumed = await prepareWindow("today", dir, next, first.labels);
      expect(resumed.expired).toEqual([expired.url]);
      expect(resumed.items.map(item => item.title)).toEqual(["Headline", "Corrected"]);
      expect((await prepareWindow("thisweek", dir, next, weekly.labels)).expired).toEqual([]);
      const replay = await prepareWindow("today", dir, next, resumed.labels);
      expect(replay.expired).toEqual([]);
      expect(replay.labels).toEqual(resumed.labels);
      await expect(prepareWindow("today", dir, next, weekly.labels)).rejects.toThrow("different news window");
      await pruneOldDays(dir, 0, next);
      await expect(prepareWindow("today", dir, next, first.labels)).rejects.toThrow("reconstruct");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("thismonth includes the 720-hour boundary and expires it on resume", async () => {
    const dir = await mkdtemp(join(tmpdir(), "news-month-"));
    try {
      const start = new Date("2026-12-14T12:00:00Z");
      const boundary = makeItem({
        url: "https://example.com/boundary",
        publishedAt: "2026-11-14T12:00:00Z",
        firstSeenAt: "2026-11-14T12:00:00Z",
      });
      const recent = makeItem({ publishedAt: "2026-12-13T12:00:00Z", firstSeenAt: "2026-12-13T12:00:00Z" });
      await upsertFeedItems(dir, "nyt", [
        { ...boundary, url: "https://example.com/older", publishedAt: "2026-11-14T11:59:59Z" },
        boundary,
        recent,
      ]);
      const month = await prepareWindow("thismonth", dir, start, {});
      expect(month.labels.window).toBe("30d");
      expect(month.items.map(item => item.url)).toEqual([boundary.url, recent.url]);
      const week = await prepareWindow("thisweek", dir, start, {});
      expect(week.items.map(item => item.url)).toEqual([recent.url]);
      const next = await prepareWindow("thismonth", dir, new Date(start.getTime() + 1000), month.labels);
      expect(next.expired).toEqual([boundary.url]);
      expect(next.items.map(item => item.url)).toEqual([recent.url]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("extractGoogleTrendsItems extracts publisher articles and merges duplicate URLs", () => {
    const trendsXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss xmlns:ht="https://trends.google.com/trending/rss" version="2.0">
  <channel>
    <title>Daily Search Trends</title>
    <item>
      <title>topic alpha &amp; beta</title>
      <link>https://trends.google.com/trending/rss?geo=US</link>
      <pubDate>Thu, 26 Nov 2026 09:40:00 -0800</pubDate>
      <ht:news_item>
        <ht:news_item_title>Team&apos;s Star Out &amp; Injured</ht:news_item_title>
        <ht:news_item_snippet/>
        <ht:news_item_url>https://www.espn.com/story?id=1&amp;utm_source=trends</ht:news_item_url>
        <ht:news_item_source>ESPN</ht:news_item_source>
      </ht:news_item>
      <ht:news_item>
        <ht:news_item_title>Second Angle</ht:news_item_title>
        <ht:news_item_snippet>Lead summary here.</ht:news_item_snippet>
        <ht:news_item_url>https://www.cbssports.com/story-2</ht:news_item_url>
        <ht:news_item_source>CBS Sports</ht:news_item_source>
      </ht:news_item>
    </item>
    <item>
      <title>topic gamma</title>
      <link>https://trends.google.com/trending/rss?geo=US</link>
      <pubDate>Thu, 26 Nov 2026 10:00:00 -0800</pubDate>
      <ht:news_item>
        <ht:news_item_title>Team&apos;s Star Out</ht:news_item_title>
        <ht:news_item_snippet>Filled snippet.</ht:news_item_snippet>
        <ht:news_item_url>https://www.espn.com/story?id=1</ht:news_item_url>
        <ht:news_item_source>ESPN</ht:news_item_source>
      </ht:news_item>
    </item>
  </channel>
</rss>`;

    expect(isGoogleTrendsFeed(trendsXml)).toBe(true);
    expect(isGoogleTrendsFeed("<rss version=\"2.0\"><channel></channel></rss>")).toBe(false);

    const items = extractGoogleTrendsItems(
      {
        id: "google-trends-us",
        name: "Google Trends US",
        category: "general",
        url: "https://trends.google.com/trending/rss?geo=US",
      },
      trendsXml,
      "2026-11-26T18:00:00.000Z",
    );

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      url: "https://www.espn.com/story?id=1",
      title: "Team's Star Out & Injured",
      summary: "Filled snippet.",
      publisher: "ESPN",
      tags: ["topic alpha & beta", "topic gamma"],
      publishedAt: "2026-11-26T17:40:00.000Z",
    });

    const doc = toDocument(items[0]!);
    expect(Object.keys(doc.meta).sort()).toEqual([
      "category",
      "date",
      "description",
      "first_seen_at",
      "publisher",
      "source",
      "tags",
      "title",
    ]);
    expect(doc.meta.date).toBe("2026-11-26T17:40:00.000Z");
    const direct = makeItem({ url: doc.url, publishedAt: null });
    // Archived Trends rows lack the explicit topic marker.
    const merged = mergeFeedItems({ ...items[0]!, dateKind: undefined }, direct);
    expect(toDocument(merged).meta).not.toHaveProperty("published_date");
    expect(doc.meta.tags).toEqual(items[0]!.tags);
    expect(doc.body).toBeUndefined();
  });

  test("extractNewsSitemapItems handles standard and custom prefixes, filtering, and duplicate URLs", () => {
    const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:n="http://www.google.com/schemas/sitemap-news/0.9"
        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
  <url>
    <loc><![CDATA[https://www.espn.com/nba/story?id=9&utm_source=sitemap]]></loc>
    <lastmod>2026-11-27T09:15:00Z</lastmod>
    <image:image>
      <image:title>Wrong Image Title</image:title>
      <image:caption>Arena warmups before tipoff.</image:caption>
    </image:image>
    <n:news>
      <n:publication>
        <n:name>ESPN</n:name>
        <n:language>en</n:language>
      </n:publication>
      <n:publication_date>2026-11-27T08:00:00Z</n:publication_date>
      <n:title><![CDATA[Star Guard Cleared &amp; Ready]]></n:title>
      <n:keywords>NBA, Playoffs</n:keywords>
      <n:stock_tickers>DIS</n:stock_tickers>
    </n:news>
  </url>
  <url>
    <loc>https://www.espn.com/nba/story?id=9</loc>
    <n:news>
      <n:publication>
        <n:name>ESPN</n:name>
        <n:language>en</n:language>
      </n:publication>
      <n:publication_date>2026-11-27T08:00:00Z</n:publication_date>
      <n:title>Star Guard Cleared &amp; Ready</n:title>
      <n:keywords>Basketball</n:keywords>
    </n:news>
  </url>
  <url>
    <loc>https://www.espn.com/deportes/nota</loc>
    <n:news>
      <n:publication>
        <n:name>ESPN Deportes</n:name>
        <n:language>es</n:language>
      </n:publication>
      <n:publication_date>2026-11-27T08:00:00Z</n:publication_date>
      <n:title>Nota en español</n:title>
    </n:news>
  </url>
  <url>
    <loc>https://www.cnn.com/cnn-underscored/deals/black-friday</loc>
    <n:news>
      <n:publication>
        <n:name>CNN</n:name>
        <n:language>en</n:language>
      </n:publication>
      <n:publication_date>2026-11-27T08:00:00Z</n:publication_date>
      <n:title>Best Black Friday Deals</n:title>
    </n:news>
  </url>
  <url>
    <loc>https://www.usatoday.com/story/shopping/deals/2026/11/27/sale/123/</loc>
    <n:news>
      <n:publication>
        <n:name>USA Today</n:name>
        <n:language>en</n:language>
      </n:publication>
      <n:publication_date>2026-11-27T08:00:00Z</n:publication_date>
      <n:title>Top Holiday Sales</n:title>
    </n:news>
  </url>
</urlset>`;

    expect(isNewsSitemap(sitemapXml)).toBe(true);
    expect(isNewsSitemap("<rss version=\"2.0\"><channel></channel></rss>")).toBe(false);

    const items = extractNewsSitemapItems(
      {
        id: "espn-sitemap",
        name: "ESPN",
        category: "sports",
        url: "https://www.espn.com/googlenewssitemap",
      },
      sitemapXml,
      "2026-11-27T09:20:00.000Z",
    );

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      url: "https://www.espn.com/nba/story?id=9",
      title: "Star Guard Cleared & Ready",
      publisher: null,
      caption: "Arena warmups before tipoff.",
      tags: ["NBA", "Playoffs", "DIS", "Basketball"],
      publishedAt: "2026-11-27T08:00:00.000Z",
      updatedAt: "2026-11-27T09:15:00.000Z",
    });
    const doc = toDocument(items[0]!);
    expect(doc.meta.published_date).toBe("2026-11-27T08:00:00.000Z");
    expect(doc.meta.description).toContain("NBA, Playoffs");
    expect(doc.meta.description).not.toContain("Arena warmups");
    expect(doc.body).toBeUndefined();
  });
});

describe("per-feed JSONL store", () => {
  test("upsertFeedItems preserves earliest firstSeenAt and writes feed/<feedId>/YYYY-MM-DD.jsonl", async () => {
    const dir = await mkdtemp(join(tmpdir(), "news-store-"));
    try {
      const first = await upsertFeedItems(dir, "nyt", [
        makeItem({ url: "https://example.com/b", firstSeenAt: "2026-11-24T12:05:00.000Z" }),
        makeItem({ url: "https://example.com/a", firstSeenAt: "2026-11-24T12:05:00.000Z" }),
      ]);
      expect(first).toEqual({ added: 2, updated: 0, unchanged: 0 });

      const repeat = await upsertFeedItems(dir, "nyt", [
        makeItem({ url: "https://example.com/a", firstSeenAt: "2026-11-24T12:20:00.000Z" }),
      ]);
      expect(repeat).toEqual({ added: 0, updated: 0, unchanged: 1 });

      const updated = await upsertFeedItems(dir, "nyt", [
        makeItem({
          url: "https://example.com/a",
          title: "Updated Headline",
          updatedAt: "2026-11-24T12:30:00.000Z",
          firstSeenAt: "2026-11-24T12:35:00.000Z",
        }),
      ]);
      expect(updated).toEqual({ added: 0, updated: 1, unchanged: 0 });

      const lines = (await Bun.file(join(dir, "nyt/2026-11-24.jsonl")).text())
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as FeedItem);
      expect(lines.map((item) => item.url)).toEqual([
        "https://example.com/a",
        "https://example.com/b",
      ]);
      expect(lines[0]!.title).toBe("Updated Headline");
      expect(lines[0]!.firstSeenAt).toBe("2026-11-24T12:05:00.000Z");

      const cursor = {
        etag: '"v1"',
        lastModified: null,
        lastPollAt: "2026-11-24T12:35:00.000Z",
        lastOkAt: "2026-11-24T12:35:00.000Z",
        consecutiveFailures: 0,
        backoffUntil: null,
        lastError: null,
      };
      await writeFeedState(dir, "nyt", cursor);
      expect(await readFeedState(dir, "nyt")).toEqual(cursor);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("readWindow filters by exact rolling window, deduplicates across feeds, and pruneOldDays preserves state.json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "news-store-"));
    try {
      const now = new Date("2026-11-24T15:00:00.000Z");
      await upsertFeedItems(dir, "nyt", [
        makeItem({
          url: "https://example.com/fresh",
          publishedAt: "2026-11-23T16:00:00.000Z",
          firstSeenAt: "2026-11-23T16:05:00.000Z",
        }),
        makeItem({
          url: "https://example.com/stale-for-today",
          publishedAt: "2026-11-23T14:00:00.000Z",
          firstSeenAt: "2026-11-23T14:05:00.000Z",
        }),
      ]);
      await upsertFeedItems(dir, "ap", [
        makeItem({
          feedId: "ap",
          url: "https://example.com/fresh",
          title: "Fresher copy",
          publishedAt: "2026-11-23T16:00:00.000Z",
          updatedAt: "2026-11-23T17:00:00.000Z",
          firstSeenAt: "2026-11-23T17:05:00.000Z",
        }),
      ]);
      await writeFeedState(dir, "nyt", {
        etag: null,
        lastModified: null,
        lastPollAt: "2026-11-24T15:00:00.000Z",
        lastOkAt: "2026-11-24T15:00:00.000Z",
        consecutiveFailures: 0,
        backoffUntil: null,
        lastError: null,
      });

      const today = await readWindow(dir, 24, now);
      expect(today.map((item) => item.url)).toEqual(["https://example.com/fresh"]);
      expect(today[0]!.title).toBe("Fresher copy");
      expect(today[0]!.firstSeenAt).toBe("2026-11-23T16:05:00.000Z");

      const week = await readWindow(dir, 24 * 7, now);
      expect(week.map((item) => item.url)).toEqual([
        "https://example.com/fresh",
        "https://example.com/stale-for-today",
      ]);

      const pruned = await pruneOldDays(dir, 0, new Date("2026-11-24T00:00:00.000Z"));
      expect(pruned).toEqual(["ap/2026-11-23.jsonl", "nyt/2026-11-23.jsonl"]);
      expect(await readdir(join(dir, "nyt"))).toEqual(["state.json"]);
      expect(await readdir(join(dir, "ap"))).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("readWindow merges RSS summary/authors with newer sitemap tags and prefers direct publisher over Google Trends", async () => {
    const dir = await mkdtemp(join(tmpdir(), "news-merge-"));
    try {
      const now = new Date("2026-11-27T12:00:00.000Z");
      await upsertFeedItems(dir, "nyt", [
        makeItem({
          feedId: "nyt",
          url: "https://www.nytimes.com/2026/11/27/business/story.html",
          source: "The New York Times",
          summary: "Detailed RSS summary from NYT.",
          content: "Full RSS content.",
          authors: ["Jane Doe"],
          tags: ["Economy"],
          publishedAt: "2026-11-27T08:00:00.000Z",
          firstSeenAt: "2026-11-27T08:05:00.000Z",
        }),
      ]);
      await upsertFeedItems(dir, "nyt-sitemap", [
        makeItem({
          feedId: "nyt-sitemap",
          url: "https://www.nytimes.com/2026/11/27/business/story.html",
          source: "The New York Times",
          summary: "",
          content: "",
          authors: [],
          tags: ["Markets", "economy"],
          publishedAt: "2026-11-27T08:00:00.000Z",
          updatedAt: "2026-11-27T09:00:00.000Z",
          firstSeenAt: "2026-11-27T09:05:00.000Z",
        }),
      ]);
      await upsertFeedItems(dir, "google-trends-us", [
        makeItem({
          feedId: "google-trends-us",
          url: "https://www.nytimes.com/2026/11/27/business/story.html",
          source: "Google Trends US",
          publisher: "The New York Times",
          summary: "",
          content: "",
          authors: [],
          tags: ["inflation report"],
          publishedAt: "2026-11-27T10:00:00.000Z",
          updatedAt: null,
          firstSeenAt: "2026-11-27T10:35:00.000Z",
        }),
      ]);

      const items = await readWindow(dir, 24, now);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        feedId: "nyt-sitemap",
        source: "The New York Times",
        publisher: null,
        summary: "Detailed RSS summary from NYT.",
        content: "Full RSS content.",
        authors: ["Jane Doe"],
        tags: ["Markets", "economy", "inflation report"],
        firstSeenAt: "2026-11-27T08:05:00.000Z",
        updatedAt: "2026-11-27T09:00:00.000Z",
      });

      expect(toDocument(items[0]!).meta.published_date).toBe("2026-11-27T08:00:00.000Z");

      const merged = mergeFeedItems(
        makeItem({ summary: "Comments", content: "" }),
        makeItem({ summary: "Real abstract.", updatedAt: "2026-11-24T13:00:00.000Z" }),
      );
      expect(merged.summary).toBe("Real abstract.");

      await upsertFeedItems(dir, "bbc-news", [
        makeItem({
          feedId: "bbc-news",
          url: "https://www.bbc.co.uk/news/articles/c123/?at_medium=RSS&at_campaign=rss",
          source: "BBC News",
          summary: "BBC RSS summary.",
          tags: ["World"],
          publishedAt: "2026-11-27T08:00:00.000Z",
          firstSeenAt: "2026-11-27T08:05:00.000Z",
        }),
      ]);
      await upsertFeedItems(dir, "bbc-sitemap", [
        makeItem({
          feedId: "bbc-sitemap",
          url: "https://www.bbc.com/news/articles/c123",
          source: "BBC News",
          summary: "",
          tags: ["UK"],
          publishedAt: "2026-11-27T08:00:00.000Z",
          updatedAt: "2026-11-27T09:00:00.000Z",
          firstSeenAt: "2026-11-27T09:05:00.000Z",
        }),
      ]);
      const bbcMerged = (await readWindow(dir, 24, now)).filter((item) =>
        item.url.includes("articles/c123"),
      );
      expect(bbcMerged).toHaveLength(1);
      expect(bbcMerged[0]).toMatchObject({
        url: "https://www.bbc.com/news/articles/c123",
        summary: "BBC RSS summary.",
        tags: ["UK", "World"],
      });

      // An existing snapshot has both keys. Delete only the tracked one on first resume.
      const tracked = "https://www.bbc.com/news/articles/c123?at_medium=RSS&at_campaign=rss";
      const oldUrls = [items[0]!.url, bbcMerged[0]!.url, tracked].sort();
      const migrated = await prepareWindow("today", dir, now, {
        "source.as_of": now.toISOString(),
        "source.urls_sha256": Bun.SHA256.hash(JSON.stringify(oldUrls), "hex"),
      });
      expect(migrated.expired).toEqual([tracked]);
      expect(migrated.items).toHaveLength(2);
      const replay = await prepareWindow("today", dir, now, migrated.labels);
      expect(replay.expired).toEqual([]);
      expect(replay.items).toEqual(migrated.items);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
