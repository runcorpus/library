import { expect, test } from "bun:test";
import { document } from "./stream";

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
