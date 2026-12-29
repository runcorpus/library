import { expect, test } from "bun:test";
import { document } from "./documents";
import { reportEntries } from "./reports";
import type { Source } from "./source";

test("an order opinion points to its own docket when several orders start on one page", () => {
  const file: Source = {
    url: "https://www.supremecourt.gov/opinions/preliminaryprint/609US2PP_Ord.pdf",
    volume: 609, term: "2025", type: "Preliminary print",
    cases: [{
      type: "Opinion relating to an order", date: "2026-06-30", docket: "25-524",
      parties: "Jones v. United States", page: 29, citation: "609 U.S. 1228", author: "SS",
    }],
  };
  const pages = [
    "PRELIMINARY PRINT—ORDERS\nVolume 609 U. S. Part 2\nPages 1202–1251",
    "Reporter’s Note",
    ...Array<string>(26).fill(""),
    "June 30, 2026\nNo. 25–899. Trump v. Doe. Certiorari denied.\n" +
      "No. 25–524. Jones v. United States. Certiorari denied.\n" +
      "Statement of Justice Sotomayor respecting the denial of certiorari.",
  ];
  const records = reportEntries(file, pages, []).map(entry => document(file, entry));
  const order = records.find(r => r.meta.docket === "25-524" && r.meta.type === "Reported order");
  const statement = records.find(r => r.meta.type === "Statement");
  expect(order?.meta.citation).toBe("609 U.S. 1228");
  expect(statement?.meta.opinion).toBe(order!.url);
  expect(statement?.body.data).toStartWith("Statement of Justice Sotomayor");
  expect(statement?.body.data).not.toContain("Trump");
});
