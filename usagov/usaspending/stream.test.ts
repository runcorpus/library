import { expect, test } from "bun:test";
import { document, reconcile } from "./stream";

test("embedded DUNS references stay out of the award preview and modification history", () => {
  const action = {
    award: "CONT_AWD_X_4900_-NONE-_-NONE-", id: "X", type: "PURCHASE ORDER",
    date: "2025-03-01", agency: "National Science Foundation", funding: "",
    purpose: "Training services. DUNS # 123456789", product: "Education and training",
  };
  const record = document([
    { ...action, tx: "a", modification: "0", amount: 10001, detail: action.purpose },
    { ...action, tx: "b", modification: "1", amount: -100, detail: "Change D-U-N-S to 987654321" },
  ]);
  expect(JSON.stringify(record)).not.toMatch(/123456789|987654321/);
  expect(record.meta.description).toBe(action.product);
  expect(record.meta.net_obligation_usd).toBe("99.01");
  expect(record.body.data).toContain("Modification 1 · USD -1.00");
});

test("a corrected obligation replaces its stale version regardless of sort order", () => {
  const original = {
    award: "CONT_AWD_273FCC22C0008_2700_-NONE-_-NONE-", id: "273FCC22C0008",
    tx: "2700_-NONE-_273FCC22C0008_P00004_-NONE-_0", modification: "P00004",
    type: "Contract", agency: "", funding: "", purpose: "", product: "", detail: "",
    date: "2026-08-17", amount: -577312166,
  };
  const revised = { ...original, date: "2026-12-23", amount: 0 };
  expect(reconcile(original, revised)).toEqual([revised, original]);
  expect(reconcile(revised, original)).toEqual([revised, original]);
  expect(() => reconcile(original, { ...revised, amount: 1 })).toThrow("Unresolved transaction");
});
