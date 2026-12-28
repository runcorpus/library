import { expect, test } from "bun:test";
import { discover, replace } from "./changes";
import { entries } from "./entry";
import { archives, counters, digest, snapshot, url } from "./dump";
import { resume } from "./stream";

test("repeated headings never overwrite another language or its senses", () => {
  const text = [
    "==English==", "===Noun===", "# [[present]]", "## a donation", "#: an example",
    "==Swedish==", "===Adjective===", "# married",
    "==English==", "===Verb===", "# to give",
  ].join("\n");
  const docs = [...entries({ title: "gift", page: 1, revision: 2, text })];
  expect(docs.map(d => d.url.split("#")[1])).toEqual(["English", "Swedish", "English_2"]);
  expect(docs.map(d => d.count)).toEqual([2, 1, 1]);
  expect(docs[0].body?.data).toBe("Noun\n• present\n  • a donation");
  expect(docs[1].meta.description).toBe("Adjective — married");
});

test("a saved cursor cannot skip an incomplete page range", () => {
  const base = "a".repeat(64);
  const labels = {
    ...Object.fromEntries(Object.keys(counters()).map(k => ["source." + k, "0"])),
    "source.snapshot": snapshot, "source.manifest": digest, "source.url": url,
    "source.parser": "enwiktionary/3", "source.cursor": "1", "source.refresh": "false",
    "source.complete": String(archives.length === 1), "source.pages": String(archives[0].pages),
  };
  expect(resume(base, labels).start).toBe(1);
  labels["source.pages"] = String(archives[0].pages - 1);
  expect(() => resume(base, labels)).toThrow("page index");
});

test("inline reference parameters cannot swallow following language sections", () => {
  const text = [
    "==Azerbaijani==", "===Etymology===", "{{ety|az|term<ref:{{source}}>}}",
    "==Binandere==", "===Noun===", "# [[word]]",
    "==English==", "===Noun===", "# a sense<ref>source</ref>",
  ].join("\n");
  const docs = [...entries({ title: "un", page: 1, revision: 2, text })];
  expect(docs.map(d => d.language)).toEqual(["Azerbaijani", "Binandere", "English"]);
  expect(docs[2].meta.description).toBe("Noun — a sense");
});

test("replacing a page removes just the vanished language sections", () => {
  const base = "https://en.wiktionary.org/wiki/gift#";
  const old = new Set([base + "English", base + "Swedish"]);
  const page = { title: "gift", page: 1, revision: 2, text: "==English==\n===Noun===\n# A present." };
  const result = [...replace(old, page)];
  expect(result.map(row => row.url)).toEqual([...old]);
  expect(result[1]).toEqual({ op: "delete", url: base + "Swedish" });
  expect([...replace(old)]).toEqual([...old].map(url => ({ op: "delete", url })));
});

test("change discovery follows moves across namespaces and rejects an expired cursor", async () => {
  const timestamp = "2026-12-01T00:10:00Z";
  const labels = { "source.complete": "true", "source.parser": "enwiktionary/3", "source.snapshot": "20261201" };
  const window = await discover(labels, async p => {
    if (p.curtimestamp) return { curtimestamp: "2026-12-01T00:15:00Z",
      query: { recentchanges: [{ timestamp: "2026-11-30T00:00:00Z" }] } };
    if (p.list === "recentchanges") return { query: { recentchanges: [{ ns: 116, title: "Sign gloss:A", timestamp }] } };
    if (p.letype === "move") return { query: { logevents: [
      { ns: 2, title: "User:Example/draft", timestamp, params: { target_ns: 118, target_title: "Reconstruction:X/a" } },
      { ns: 0, title: "a", timestamp, params: { target_ns: 100, target_title: "Appendix:X/a" } },
    ] } };
    return { query: { logevents: [{ ns: 0, title: "b", timestamp }] } };
  });
  expect([...window!.titles]).toEqual(["Sign gloss:A", "Reconstruction:X/a", "a", "Appendix:X/a", "b"]);
  expect(window!.labels["source.updated_through"]).toBe("2026-12-01T00:13:00Z");
  await expect(discover(labels, async () => ({ curtimestamp: "2026-12-01T00:15:00Z",
    query: { recentchanges: [{ timestamp }] } }))).rejects.toThrow("outside RecentChanges");
});
