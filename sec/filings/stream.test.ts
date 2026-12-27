import { expect, test } from "bun:test";
import { report } from "./feed";
import { archived } from "./archive";
import { locations, primary } from "./source";
import { documentFor } from "./stream";

const filing = { issuer: "Example Inc", cik: "0000001234", form: "10-K", filed: "2000-02-11",
  accession: "0000001234-00-000001", filename: "", items: "", period: "", size: 0, accepted: "" };

test("only the visible primary document is stored from a submission", () => {
  const text = primary(`<DOCUMENT>
<TYPE>10-K
<TEXT><html><head><title>omit</title></head><body><ix:header>hidden</ix:header>
<div style="display:none">duplicate</div><p>Annual <ix:nonNumeric>report</ix:nonNumeric></p></body></html></TEXT>
</DOCUMENT>
<DOCUMENT>
<TYPE>EX-99
<TEXT>Exhibit</TEXT>
</DOCUMENT>`, filing.form);
  expect(text).toEqual("Annual report");
  expect(primary("<DOCUMENT>\n<TYPE>8-K\n<TEXT>Current report\n/TEXT\n<PAGE>\n</DOCUMENT>\n<DOCUMENT>\n<TYPE>EX-4\n<TEXT>Note</TEXT>", "8-K")).toBe("Current report");
  expect(documentFor(filing, text).url).toEndWith("/1234/0000001234-00-000001.txt");
});

test("mismatched archive reports stay in the SEC gap set", () => {
  const row = { metadata_documents: '[{"type":"10-K","filename":"report.htm"}]', text: "Annual report" };
  expect(archived(filing, row)).toBe(row.text);
  expect(archived({ ...filing, filename: "different.htm" }, row)).toBeUndefined();
  expect(archived({ ...filing, form: "8-K" }, row)).toBeUndefined();
  expect(archived(filing, { ...row, "metadata_filing-date": "20000212" })).toBeUndefined();

  const f = { ...filing, filename: "report.htm" };
  const submission = "<ACCESSION-NUMBER>" + f.accession + "\r<FILING-DATE>20000211\r<DOCUMENT>\r" +
    "<TYPE>10-K\r<FILENAME>report.htm\r<TEXT><XBRL>Annual report</XBRL></TEXT>\r</DOCUMENT>";
  expect(report(f, submission)).toBe("Annual report");
  expect(report({ ...f, accession: "0000001234-00-000002" }, submission)).toBeUndefined();
  expect(report(f, submission.replace("report.htm", "exhibit.htm"))).toBeUndefined();
});

test("a graphic listed before the report is never the filing body or URL", () => {
  const text = primary(`<DOCUMENT>
<TYPE>GRAPHIC
<TEXT>image data</TEXT>
</DOCUMENT>
<DOCUMENT>
<TYPE>10-K
<TEXT>Annual report</TEXT>
</DOCUMENT>`, "10-K");
  const doc = documentFor({ ...filing, filename: "map.jpg" }, text);
  expect(doc.url).toEndWith("/1234/0000001234-00-000001.txt");
  expect(doc.body?.data).toBe("Annual report");
  expect(locations(filing)).toEqual([doc.url,
    "https://www.sec.gov/Archives/edgar/data/1234/000000123400000001/0000001234-00-000001.txt"]);
  expect(locations({ ...filing, filename: "report.htm" })).toHaveLength(3);
});

test("distinguish an empty or mismatched SEC report from a failed download", () => {
  const empty = primary("<DOCUMENT>\n<TYPE>10-K\n<TEXT>\n\n</TEXT>\n</DOCUMENT>", "10-K");
  for (const html of ["<HTML>", "<HTML><HEAD><TITLE>UNITED STATES</TITLE></HEAD><BODY>"]) {
    expect(primary("<DOCUMENT>\n<TYPE>8-K\n<TEXT>" + html + "</TEXT>\n</DOCUMENT>", "8-K")).toEqual({
      missing: "SEC primary HTML has no visible body text.",
    });
  }
  expect(primary("<html><body>", "8-K")).toBe("");
  const doc = documentFor(filing, empty);
  expect(doc.meta.description).toContain("text section is empty");
  expect(doc.body).toBeUndefined();
  const mismatch = primary("CONFORMED SUBMISSION TYPE: 10-K\n<DOCUMENT>\n<TYPE>U-3A-2\n<TEXT>Other filing</TEXT>\n</DOCUMENT>\n</IMS-DOCUMENT>", "10-K");
  expect(documentFor(filing, mismatch).body).toBeUndefined();
  const header = "ACCESSION NUMBER: " + filing.accession + "\n</SEC-HEADER>\n";
  expect(documentFor(filing, primary(header + "</SEC-DOCUMENT>", "10-K")).body).toBeUndefined();
  expect(primary("<DOCUMENT>\n<TYPE>8-K\n<TEXT>[.tx]1-4</TEXT>", "8-K")).toEqual({
    missing: "SEC primary section contains only a page reference.",
  });
  const short = primary("<DOCUMENT>\n<TYPE>8-K\n<TEXT>ss</TEXT>\n</DOCUMENT>", "8-K");
  expect(documentFor(filing, short).meta.description).toContain("fewer than three characters");
  expect(() => documentFor(filing, "ss")).toThrow();
  expect(() => documentFor(filing, "")).toThrow();
  expect(() => primary("<DOCUMENT>\n<TYPE>EX-99\n<TEXT></TEXT>", "10-K")).toThrow();
});
