import { expect, test } from "bun:test";
import { monthly, useChangelog } from "./refresh";
import type { ChangeBatch } from "./source";

test("only the next two consecutive monthly releases can use a changelog", () => {
  const base = "2026-11-18.0", december = "2026-12-16.0";
  const january = "2027-01-20.0", february = "2027-02-17.0";
  expect(useChangelog(base, base, december, base)).toBe(true);
  expect(useChangelog(december, base, january, december)).toBe(true);
  expect(useChangelog(january, base, february, january)).toBe(false);
  expect(useChangelog(base, base, january, december)).toBe(false);
  expect(useChangelog("2026-12-16.1", base, january, december)).toBe(false);
});

test("balanced counts cannot hide a missing replacement or retire a place early", async () => {
  const added = "88013475-731b-42f7-ac7b-3a3131f92b9c";
  const changed = "f74b4f52-fde8-47e3-8a8f-54fea3053858";
  const removed = "ec033639-55ec-4673-aa63-9fdae4a6a79d";
  const ignored = "4f00cc42-ba51-4a40-a8e8-1cf968e1481a";
  async function* feed(): AsyncGenerator<ChangeBatch> {
    yield { kind: "added", rows: [{ id: added }] };
    yield { kind: "data_changed", rows: [
      { id: changed, columns_changed: ["addresses"] },
      { id: ignored, columns_changed: ["websites"] },
    ] };
    yield { kind: "removed", rows: [{ id: removed }] };
  }
  const prefix = "https://explore.overturemaps.org/?feature=places.place.";
  const delta = await monthly(feed(), 3, 3, prefix);
  try {
    expect(delta.select([added, ignored])).toEqual([true, false]);
    expect(() => [...delta.removed()]).toThrow("Missing changed places");
    expect(delta.select([changed])).toEqual([true]);
    expect([...delta.removed()]).toEqual([{ op: "delete", url: prefix + removed }]);
  } finally {
    delta.close();
  }
});
