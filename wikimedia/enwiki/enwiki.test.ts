import { expect, test } from "bun:test";
import { article, parseXml } from "./articles";
import { completedBaseline, parseManifest, resumeIndex } from "./source";

test("the manifest orders disjoint page ranges numerically and rejects foreign or overlapping files", () => {
  const date = "2026-12-01";
  const entry = (range: string) => `${"a".repeat(64)}  enwiki-${date}-${range}.xml.bz2`;
  const text = [entry("p110p180"), entry("p20p108")].join("\n");
  expect(parseManifest(text, date).map(file => file.first)).toEqual([20, 110]);
  expect(() => parseManifest(text + "\n" + entry("p108p109"), date)).toThrow("Overlapping");
  expect(() => parseManifest(text, "2026-11-01")).toThrow();
  expect(() => parseManifest(text.replace("enwiki", "../enwiki"), date)).toThrow();
});

test("resume rejects a changed dump, a premature completion or an outdated parser", () => {
  const date = "2026-12-01";
  const identity = {
    "source.snapshot": date, "source.manifest": "a".repeat(64), "source.parser": "enwiki/5",
    "source.url": `https://dumps.wikimedia.org/other/mediawiki_content_current/enwiki/${date}/xml/bzip2/`,
  };
  const saved = { ...identity, "source.cursor": "1", "source.complete": "false" };
  expect(resumeIndex(saved, identity, 2)).toBe(1);
  expect(() => resumeIndex({ ...saved, "source.manifest": "b".repeat(64) }, identity, 2)).toThrow();
  expect(() => resumeIndex({ ...saved, "source.complete": "true" }, identity, 2)).toThrow();

  const done = { ...identity, "source.cursor": "2", "source.complete": "true" };
  expect(completedBaseline(done, date)).toBe("2026-12-01T00:00:00Z");
  expect(() => completedBaseline(done, date, false)).toThrow("Rebuild");
  const searchOnly = { ...done, "source.parser": "enwiki/4" };
  expect(completedBaseline(searchOnly, date, false)).toBe("2026-12-01T00:00:00Z");
  expect(() => completedBaseline({ ...searchOnly, "source.complete": "false" }, date, false)).toThrow();
  for (const parser of ["enwiki/3", "enwiki/4"]) {
    expect(() => resumeIndex({ ...saved, "source.parser": parser }, identity, 2)).toThrow();
    expect(() => completedBaseline({ ...done, "source.parser": parser }, date)).toThrow("Rebuild");
  }
});

const root = '<mediawiki xml:lang="en">';
const page = (id: number, text: string, ns = 0) =>
  `<page><title>Café &amp; tea</title><ns>${ns}</ns><id>${id}</id>` +
  `<revision><id>9876</id><text>${text}</text></revision></page>`;

async function documents(xml: string) {
  // Split even multibyte characters and XML entities across input chunks.
  const input = async function* () {
    for (const byte of Buffer.from(xml)) yield Uint8Array.of(byte);
  };
  return Array.fromAsync(parseXml(input(), { first: 1, last: 10 }));
}

test("the native short description goes in metadata and the full introduction stays in the body", async () => {
  const xml = root + page(1, "Talk", 1) + page(2, "#REDIRECT [[Tea]]") + page(3, "") +
    page(4, "Redirect").replace("<revision>", '<redirect title="Tea"/><revision>') +
    page(5, "{{Short description|Hot beverages}}\nTry [[black tea]] &amp; coffee. Both contain caffeine.") + "</mediawiki>";
  expect(await documents(xml)).toEqual([{
    url: "https://en.wikipedia.org/wiki/Caf%C3%A9_%26_tea",
    meta: { title: "Café & tea", description: "Hot beverages" },
    body: { filetype: "txt", data_type: "text/plain", data: "Try black tea & coffee. Both contain caffeine." },
  }]);
});

test("extreme percentage precision cannot abort extraction", () => {
  const doc = article("Rate", "Rate: {{percentage|1|2|decimals=100000}}.");
  expect(doc?.body.data).toBe("Rate: 50%.");
});

test("missing or uninformative short descriptions use the opening, then table headings", () => {
  for (const template of ["", "{{Short description|None}}", "{{Short description|Tea}}"]) {
    const doc = article("Tea", template + "\nTea is a drink.");
    expect(doc?.meta).toEqual({ title: "Tea", description: "Tea is a drink." });
    expect(doc?.body.data).toBe("Tea is a drink.");
  }
  const wrapped = article("Tea", "'''Tea''' {{citation needed span|is a [[drink]].|date=June 2026}}");
  expect(wrapped?.meta.description).toBe("Tea is a drink.");
  expect(wrapped?.body.data).toBe("Tea is a drink.");
  const table = "{| class=\"wikitable\"\n! Fellow !! Field of Study\n|-\n| A || Music\n|-\n| B || History\n|}";
  for (const lead of ["Fellows", "Fellows."]) {
    const doc = article("Fellows", `{{Short description|None}}\n'''${lead}'''\n\n${table}`);
    expect(doc?.meta.description).toBe("2 entries with columns for Fellow and Field of Study.");
    expect(doc?.body.data).toBe(lead);
  }
  const related = article("Fellows", `Fellows\n\n${table}\n\n==See also==\n* [[Fellowships]]`);
  expect(related?.meta.description).toBe("2 entries with columns for Fellow and Field of Study.");
  expect(related?.body.data).toContain("Fellowships");
  expect(() => article("Tea", "Tea\n\n{|\n| A || B\n|}")).toThrow("distinct article description");
  expect(() => article("Tea", "Tea")).toThrow("https://en.wikipedia.org/wiki/Tea");
});

test("truncated XML, history dumps and out-of-range pages fail before checkpointing", async () => {
  const valid = root + page(1, "Example") + "</mediawiki>";
  for (const xml of [
    valid.slice(0, -1),
    valid.replace("en", "de"),
    valid.replace("</page>", "<revision/></page>"),
    root + page(11, "Outside") + "</mediawiki>",
  ]) await expect(documents(xml)).rejects.toThrow();
});

test("eight workers preserve serial article order, metadata and filtering across batches", async () => {
  const xml = root + Array.from({ length: 550 }, (_, i) =>
    page(i + 1, i % 19 === 0 ? "#REDIRECT [[Tea]]" + (i === 19 ? " ".repeat(140000) : "") :
      "{{Short description|Tea " + i + "}}\nCafé [[tea]] " + i + "." + (i === 1 ? " [[word]].".repeat(60) : ""),
      i % 11 === 0 ? 1 : 0).replace("Café &amp; tea", "Tea " + i)
  ).join("") + "</mediawiki>";
  async function* input() {
    const bytes = Buffer.from(xml);
    for (let offset = 0; offset < bytes.length; offset += 4093) yield bytes.subarray(offset, offset + 4093);
  }
  const range = { first: 1, last: 550 };
  const expected = await Array.fromAsync(parseXml(input(), range, 1));
  expect(expected.length).toBeGreaterThan(400);
  expect(await Array.fromAsync(parseXml(input(), range, 8))).toEqual(expected);
});

test("a blank win-draw-loss table cell keeps the article and populated results", async () => {
  for (const empty of ["{{WDL|}}", "{{Win draw lose}}", "{{WDL|note=unknown}}"]) {
    const xml = root + page(1, "Manager history.\n" + empty + "\nRecord: {{WDL|263|127|53|83}}\nEnd.") + "</mediawiki>";
    const docs = await documents(xml);
    expect(docs).toHaveLength(1);
    const body = docs[0].body.data;
    expect(body).toContain("Manager history.");
    expect(body).toContain("48.3%");
    expect(body).toContain("End.");
  }
});

test("previews cap Unicode code points without truncating article identity or body", () => {
  const prefix = "🌎".repeat(255);
  const title = prefix + " extended";
  const data = "文".repeat(256);
  const doc = article(title, data);
  expect(doc?.meta).toEqual({ title: prefix, description: "文".repeat(255) });
  expect(doc?.url).toEndWith("_extended");
  expect(doc?.body.data).toBe(data);
  expect(article("Planet", "{{Short description|" + prefix + "!}}\nThe Earth.")?.meta)
    .toEqual({ title: "Planet", description: prefix });
});
