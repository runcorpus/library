import { describe, expect, test } from "bun:test";
import { reconcile } from "./archive";
import {
  canonicalizeUrl,
  cleanWikitext,
  mergeEventItems,
  parseDayWikitext,
  portalDate,
  toDocument,
  type CurrentEventItem,
} from "./wikipedia";

function makeItem(overrides: Partial<CurrentEventItem> = {}): CurrentEventItem {
  return {
    url: "https://www.reuters.com/world/story-1",
    title: "Headline summary.",
    summary: "Headline summary.",
    date: "2026-11-26",
    updatedAt: "2026-11-26T22:00:00.000Z",
    category: "Armed conflicts and attacks",
    topics: ["Middle Eastern crisis"],
    sources: ["Reuters"],
    wikipediaPath: "/wiki/Portal:Current_events/2026_November_26",
    revisionId: 1388241307,
    ...overrides,
  };
}

describe("wikimedia/current-events parser", () => {
  test("cleanWikitext unwraps wikilinks, templates, and entities", () => {
    expect(
      cleanWikitext(
        "<!-- comment -->Two [[Italy|Italian]] forces in [[Saada Governorate]]s move {{cvt|17|km|mi}} {{small|(approx.)}} &amp; hold.",
      ),
    ).toBe("Two Italian forces in Saada Governorates move 17 km (approx.) & hold.");
  });

  test("parseDayWikitext resolves categories, topic stacks, multiple citations, and skips unsourced bullets", () => {
    const wikitext = `{{Current events|year=2026|month=11|day=26|top=yes}}
<!-- All news items below this line -->
'''Armed conflicts and attacks'''
*[[Middle Eastern crisis (2023–present)|Middle Eastern crisis]]
**[[2026 Iran war]]
***[[2026 Iranian strikes on Kuwait]]
****Two [[Italy|Italian]] technicians working for [[Rheinmetall]] are killed in [[Kuwait]]. [https://www.bbc.com/news/articles/c39w9y5dx4k5o/ (BBC News)]
**Unsourced background note without any link.
*[[Aftermath of the July Uprising]]
**A clash in [[Bangladesh]] leaves one dead. [https://www.thedailystar.net/news/1?utm_source=wiki (''The Daily Star'')] [https://www.reuters.com/world/asia/1 (Reuters)]

'''Business and economy'''
*[[Eurozone]]
**Pablo Hernández de Cos is elected [[ECB]] president. [https://www.ft.com/content/abc (Financial Times)]
**Same story duplicate reference. [https://www.ft.com/content/abc?ref=portal (FT)]`;

    const items = parseDayWikitext(
      "2026-11-26",
      "/wiki/Portal:Current_events/2026_November_26",
      1388241307,
      "2026-11-26T22:00:00.000Z",
      wikitext,
    );

    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      url: "https://www.bbc.com/news/articles/c39w9y5dx4k5o",
      title: "2026 Iranian strikes on Kuwait",
      category: "Armed conflicts and attacks",
      topics: ["Middle Eastern crisis", "2026 Iran war", "2026 Iranian strikes on Kuwait"],
      sources: ["BBC News"],
      summary: "Two Italian technicians working for Rheinmetall are killed in Kuwait.",
    });
    expect(items[1]).toMatchObject({
      url: "https://www.thedailystar.net/news/1",
      title: "Aftermath of the July Uprising",
      category: "Armed conflicts and attacks",
      topics: ["Aftermath of the July Uprising"],
      sources: ["The Daily Star", "Reuters"],
      summary: "A clash in Bangladesh leaves one dead.",
    });
    expect(items[2]).toMatchObject({
      url: "https://www.ft.com/content/abc",
      title: "Eurozone",
      category: "Business and economy",
      topics: ["Eurozone"],
      sources: ["Financial Times", "FT"],
    });
    expect(items[2]!.summary).toContain("Pablo Hernández de Cos is elected ECB president.");
    expect(items[2]!.summary).toContain("Same story duplicate reference.");
  });

  test("canonicalizeUrl strips tracking parameters, fragments, and trailing slashes", () => {
    expect(canonicalizeUrl("https://www.reuters.com/world/a/?utm_source=x#top")).toBe(
      "https://www.reuters.com/world/a",
    );
  });

  test("mergeEventItems keeps earliest date and unions topics and sources", () => {
    const merged = mergeEventItems(
      makeItem({
        date: "2026-11-25",
        updatedAt: "2026-11-25T10:00:00.000Z",
        topics: ["Topic A"],
        sources: ["Reuters"],
      }),
      makeItem({
        date: "2026-11-26",
        updatedAt: "2026-11-26T12:00:00.000Z",
        summary: "Follow-up detail.",
        topics: ["topic a", "Topic B"],
        sources: ["BBC News"],
      }),
    );

    expect(merged.date).toBe("2026-11-25");
    expect(merged.updatedAt).toBe("2026-11-26T12:00:00.000Z");
    expect(merged.topics).toEqual(["Topic A", "Topic B"]);
    expect(merged.sources).toEqual(["Reuters", "BBC News"]);
    expect(merged.summary).toBe("Headline summary. Follow-up detail.");
  });
});

describe("wikimedia/current-events documents and revisions", () => {
  test("toDocument keeps allowlisted meta and preserves the full summary when shortening descriptions", () => {
    const longSummary = Array.from({ length: 100 }, (_, i) => `word${i}`).join(" ");
    const doc = toDocument(makeItem({ summary: longSummary }));

    expect(Object.keys(doc.meta).sort()).toEqual([
      "category",
      "date",
      "description",
      "sources",
      "title",
      "topics",
      "updated_at",
      "wikipedia_path",
    ]);
    expect([...doc.meta.description].length).toBeLessThanOrEqual(255);
    expect(String(doc.meta.description).endsWith("…")).toBe(true);
    expect(doc.body?.filetype).toBe("txt");
    expect(doc.body?.data_type).toBe("text/plain");
    expect(doc.body?.data).toBeTruthy();
    expect(doc.body?.data).toContain(longSummary);
    expect(doc.body?.data).not.toContain("Wikipedia Current Events");

    const shortTopLevel = toDocument(
      makeItem({
        title: "Short top-level bullet.",
        summary: "Short top-level bullet.",
        topics: [],
      }),
    );
    expect(shortTopLevel.meta.description).toContain("2026-11-26");
    expect(shortTopLevel.meta.description).toContain("Reuters");

    const shortWithTopic = toDocument(
      makeItem({
        title: "2026 Iranian strikes on Kuwait",
        summary: "Two technicians are killed in Kuwait.",
        topics: ["2026 Iranian strikes on Kuwait"],
      }),
    );
    expect(shortWithTopic.meta.title).toBe("2026 Iranian strikes on Kuwait");
    expect(shortWithTopic.meta.description).toBe("Two technicians are killed in Kuwait.");
    expect(shortWithTopic.body).toBeUndefined();
  });

  test("discovery accepts canonical calendar dates and ignores other portal subpages", () => {
    expect(portalDate("Portal:Current events/2002 January 1")).toBe("2002-01-01");
    expect(portalDate("Portal:Current events/2024 February 29")).toBe("2024-02-29");
    expect(portalDate("Portal:Current events/2023 February 29")).toBeUndefined();
    expect(portalDate("Portal:Current events/2023 March 1/Archive")).toBeUndefined();
    expect(portalDate("Portal:Current events/Archives")).toBeUndefined();
  });

  test("historical edits reconcile both sides of a URL change and preserve shared citations", async () => {
    const a = { date: "2005-01-01", revision: 1 };
    const b = { date: "2026-11-26", revision: 2 };
    const edited = { ...a, revision: 3 };
    const shared = makeItem({ date: a.date, summary: "First report." });
    const later = makeItem({ date: b.date, summary: "Later report." });
    const removed = makeItem({ date: a.date, url: "https://example.com/removed" });
    const revised = makeItem({ date: a.date, url: "https://example.com/new" });
    const untouched = makeItem({ date: b.date, url: "https://example.com/unrelated" });
    const pages = new Map([[1, [shared, removed]], [2, [later, untouched]], [3, [revised]]]);
    const read = async ({ revision }: { revision: number }) => pages.get(revision)!;

    const first = await reconcile([], [a, b], read);
    expect(first.documents.map(item => item.url)).toEqual([shared.url, removed.url, untouched.url]);
    expect(first.documents[0]?.summary).toBe("First report. Later report.");
    const delta = await reconcile([a, b], [edited, b], read);
    expect(delta.deleted).toEqual([removed.url]);
    expect(delta.documents).toEqual([revised, later]);
    const refresh = await reconcile([a, b], [edited, b], read, true);
    expect(refresh.deleted).toEqual([removed.url]);
    expect(refresh.documents).toEqual([revised, later, untouched]);
    expect(await reconcile([edited, b], [b], read)).toEqual({ deleted: [revised.url], documents: [] });
    expect(await reconcile([a, b], [a, b], async () => { throw new Error("Unexpected page read"); }))
      .toEqual({ deleted: [], documents: [] });
  });

  test("a correction with the same URL replaces the old summary", async () => {
    const day = { date: "2026-11-26", revision: 1 };
    const result = await reconcile([day], [{ ...day, revision: 2 }], async ({ revision }) =>
      [makeItem({ summary: revision === 1 ? "Incorrect." : "Corrected." })]);
    expect(result.deleted).toEqual([]);
    expect(result.documents.map(item => item.summary)).toEqual(["Corrected."]);
  });
});
