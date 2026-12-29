import { expect, test } from "bun:test";
import { brotliDecompressSync } from "node:zlib";
import { document, identity, serialize, stream } from "./stream";
import { fileCount, inventory } from "./source";

test("DOI resolver variants share one URL without losing literal suffix punctuation", () => {
  const id = identity("doi:10.1234/A?B#C%");
  expect(id.url).toBe("https://doi.org/10.1234/a%3Fb%23c%25");
  expect(identity("https://dx.doi.org/10.1234/A%3FB%23C%25?utm_source=x")).toEqual(id);
  expect(identity(id.url)).toEqual(id);
  for (const doi of ["10.5555//./-;()", "10.5555//./-;()/", "10.5555/..", "10.5555/a/../b"]) {
    const escaped = identity(doi);
    expect(identity("https://doi.org/" + doi)).toEqual(escaped);
    expect(decodeURIComponent(new URL(escaped.url).pathname.slice(1))).toBe(doi);
    expect(identity(escaped.url)).toEqual(escaped);
  }
});

test("nested bibliographic data cannot reintroduce excluded content", () => {
  const { record } = document({
    DOI: "10.1234/test", title: ["<i>Alpha</i> &amp; Beta"], description: "Alpha & Beta.",
    abstract: "excluded", link: [{ URL: "excluded" }], publisher: "Society",
    author: [{ family: "Li", affiliation: [{ name: "Lab", notes: "excluded" }] }],
    reference: [{ DOI: "10.1234/other", abstract: "excluded" }],
    "updated-by": [{ type: "retraction", DOI: "10.1234/notice", source: "retraction-watch" }],
  });
  expect(record.meta.title).toBe("Alpha & Beta");
  expect(record.meta.description).toContain("Li");
  expect(record.meta.references).toEqual([{ DOI: "10.1234/other" }]);
  expect(record.meta.updated_by?.[0].url).toBe("https://doi.org/10.1234/notice");
  expect(JSON.stringify(record)).not.toContain("excluded");
  expect(record).not.toHaveProperty("body");
});

test("annotated references retain split keys and links without embedded abstracts", () => {
  const { record } = document({
    DOI: "10.21203/rs.3.rs-6515465/v1", title: ["Deposit with annotations"],
    reference: [
      { key: "#cr-split#-ref1.1", DOI: "10.1234/test",
        unstructured: "Li, A. (2025) Study. Journal https://doi.org/10.1234/test, eng, excluded" },
      { key: "#cr-split#-ref1.2", unstructured: "excluded continuation." },
    ],
  });
  expect(record.meta.references).toEqual([
    { key: "#cr-split#-ref1.1", DOI: "10.1234/test", url: "https://doi.org/10.1234/test",
      citation: "Li, A. (2025) Study." },
    { key: "#cr-split#-ref1.2" },
  ]);
});

test("a checkpoint cannot skip a file on a mismatched row count", async () => {
  const labels = {
    "source.inventory": inventory, "source.mapping": "works-v1", "source.release": "2026-03",
    "source.files": String(fileCount), "source.cursor": "2", "source.rows": "5000",
    "source.native_titles": "4500", "source.native_descriptions": "0", "source.complete": "false",
  };
  await expect(stream({ sha256: "a".repeat(64), labels }, async function* () {
    throw Error("unexpected read");
  })).rejects.toThrow("Incompatible Crossref checkpoint");
});

test("oversized bibliographies round-trip all references in order", () => {
  const { record } = document({
    DOI: "10.1234/bibliography", title: ["Annual bibliography"], type: "journal-article",
    reference: [{ author: "First" }, { unstructured: "文".repeat(350000) }, { author: "Last" }],
  });
  const { meta } = JSON.parse(serialize(record));
  expect(Buffer.byteLength(JSON.stringify(meta))).toBeLessThanOrEqual(1048576);
  const json = brotliDecompressSync(Buffer.from(meta.references_brotli_base64, "base64"));
  expect(JSON.parse(json.toString())).toEqual(record.meta.references);
});

test("oversized repeated affiliations point to the first author with the same list", () => {
  const affiliation = [{ name: "文".repeat(180000) }];
  const { record } = document({
    DOI: "10.1234/team", title: ["Joint study"],
    author: [{ family: "Lee" }, { family: "A", affiliation }, { family: "B", affiliation }],
  });
  const { meta } = JSON.parse(serialize(record));
  expect(meta.authors[2]).toEqual({ family: "B", affiliation_from: 2 });
  expect(meta.authors[1].affiliation).toEqual(affiliation);
});
