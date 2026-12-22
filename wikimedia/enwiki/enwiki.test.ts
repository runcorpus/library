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
    "source.snapshot": date, "source.manifest": "a".repeat(64), "source.parser": "enwiki/3",
    "source.url": `https://dumps.wikimedia.org/other/mediawiki_content_current/enwiki/${date}/xml/bzip2/`,
  };
  const saved = { ...identity, "source.cursor": "1", "source.complete": "false" };
  expect(resumeIndex(saved, identity, 2)).toBe(1);
  expect(() => resumeIndex({ ...saved, "source.manifest": "b".repeat(64) }, identity, 2)).toThrow();
  expect(() => resumeIndex({ ...saved, "source.complete": "true" }, identity, 2)).toThrow();

  const done = { ...identity, "source.cursor": "2", "source.complete": "true" };
  expect(completedBaseline(done, date)).toBe("2026-12-01T00:00:00Z");
  expect(() => completedBaseline({ ...done, "source.parser": "enwiki/2" }, date)).toThrow();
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

test("missing or uninformative short descriptions are omitted without a fallback", () => {
  for (const template of ["", "{{Short description|None}}", "{{Short description|Tea}}"]) {
    const doc = article("Tea", template + "\nTea is a drink.");
    expect(doc?.meta).toEqual({ title: "Tea" });
    expect(doc?.body.data).toBe("Tea is a drink.");
  }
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
