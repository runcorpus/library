import { expect, test } from "bun:test";
import { merge } from "./partition";
import { changes } from "./stream";

test("a corrected joint filing removes the old URL and keeps unchanged parties", () => {
  const acc = "0000000001-25-000001";
  const quarter = "2025-QTR1.gz";
  const row = (source: string, id: number, ...extra: unknown[]) =>
    source + "\t" + JSON.stringify([acc, String(id).padStart(10, "0"), "Issuer " + id, "10-K", "2025-02-01", ...extra]);
  const old = [row(quarter, 1), row("2025-QTR2.gz", 2), row("CIK0000000002", 2, "2024-12-31", ["XYZ"], "")];
  const refresh = (rows: string[]) => merge(old, rows, new Set([quarter]));
  const { delta, current } = refresh([row(quarter, 3)]);
  const [removed, changed] = [...changes(delta, true)];
  expect(removed).toEqual({ op: "delete", url: [...changes(old, false)][0].url });
  expect(changed).toEqual([...changes(current, false)][0]);
  expect(changed.meta?.tickers).toEqual(["XYZ"]);
  expect(changed.meta?.otherCiks).toEqual(["0000000003"]);
  expect([...changes(refresh([old[0]]).delta, true)]).toEqual([]);
});
