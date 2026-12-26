import { expect, test } from "bun:test";
import { documents, reconcile } from "./stream";

test("a correction with unchanged metadata replaces the body and a withdrawal deletes only its URL", () => {
  const cik = "0000000001";
  function filings(values: number[]) {
    const USD = values.map((val, i) => ({
      accn: "0000000001-25-00000" + (i + 1), form: "10-K", filed: "2025-02-01", end: "2024-12-31", val,
    }));
    return documents(cik, JSON.stringify({ entityName: "Issuer", facts: { gaap: { Revenue: { units: { USD } } } } }));
  }
  const before = filings([1, 2, 3]);
  const previous = { fingerprint: "old", filings: reconcile(cik, before).filings };
  const after = filings([1, 4]);
  expect(after[1].meta).toEqual(before[1].meta);
  expect(reconcile(cik, after, previous).changes).toEqual([after[1], { op: "delete", url: before[2].url }]);
  expect(reconcile(cik, before, previous).changes).toEqual([]);
  expect(reconcile(cik, [], previous).changes).toEqual(before.map(({ url }) => ({ op: "delete", url })));
});
