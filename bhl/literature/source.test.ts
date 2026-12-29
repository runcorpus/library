import { expect, test } from "bun:test";
import { inventory, verifiedSegments } from "./source";

test("reordered OCR and legacy sequence keys cannot attach the wrong passage to a page", () => {
  const first = "First page\r\n";
  const last = "Last page\r\n";
  function entry(suffix: string, text: string) {
    return {
      key: "ocr/item-000007/item-000007-" + suffix + ".txt",
      etag: Bun.MD5.hash(text, "hex"), size: text.length, modified: "2026-04-01T00:00:00Z",
    };
  }
  const { pages } = inventory(7, [
    entry("00000042-0000", "Old text"),
    entry("00000042-0001", first),
    entry("00000043-0002", last),
  ], new Map([[42, 1], [43, 2]]));
  const hashes = Array.from(pages.values(), p => p.etag);
  const segments = verifiedSegments("Last page\n\r\nFirst page\n\r\n", new Set(hashes));
  expect(hashes.map(hash => segments.get(hash))).toEqual([first, last]);
  expect(verifiedSegments("Different text\r\n", new Set(hashes)).size).toBe(0);
});
