import { expect, test } from "bun:test";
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
    "source.parser": "enwiktionary/1", "source.cursor": "1", "source.refresh": "false",
    "source.complete": String(archives.length === 1), "source.pages": String(archives[0].pages),
  };
  expect(resume(base, labels).start).toBe(1);
  labels["source.pages"] = String(archives[0].pages - 1);
  expect(() => resume(base, labels)).toThrow("page index");
});
