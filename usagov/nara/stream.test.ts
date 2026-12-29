import { expect, test } from "bun:test";
import type { Description, Transcript } from "./catalog";
import { mapMember } from "./stream";

const record: Description = {
  naId: 10, recordType: "description", levelOfDescription: "item", title: "Petition for a bridge",
  accessRestriction: { status: "Unrestricted" }, useRestriction: { status: "Unrestricted" },
  ancestors: [{ naId: 1, levelOfDescription: "recordGroup", title: "House records", recordGroupNumber: 233 }],
  digitalObjects: [{ objectId: "20", objectUrl: "https://catalog.archives.gov/example" }],
};

test("one NAID can have two catalog paths, but a restriction on either path excludes it", () => {
  const alternate = { ...record, ancestors: [
    { naId: 2, levelOfDescription: "recordGroup", title: "Senate records", recordGroupNumber: 46 },
  ] };
  const rows = [{ record }, { record: alternate }];
  const repeated = new Map<string, string>();
  const docs = mapMember(rows, new Map(), undefined, repeated);
  expect(docs.size).toBe(1);
  expect(docs.get(10)?.doc?.meta.ancestorIds).toEqual([1, 2]);
  const restored = new Map<string, string>(JSON.parse(JSON.stringify([...repeated])));
  expect(mapMember([...rows].reverse(), new Map(), undefined, restored).size).toBe(0);
  expect(() => mapMember([{ record }, { record }], new Map(), undefined, restored)).toThrow("Inconsistent");
  const distinct = mapMember([{ record }, { record: { ...alternate, title: "Road repairs" } }], new Map());
  expect([...distinct.values()].map(r => r.doc?.url)).toEqual([
    expect.stringContaining("/10#parent-1-"), expect.stringContaining("/10#parent-2-"),
  ]);
  alternate.useRestriction = { status: "Restricted - Possibly" };
  expect(mapMember(rows, new Map()).get(10)?.doc).toBeUndefined();
  expect(mapMember(rows.reverse(), new Map()).get(10)?.doc).toBeUndefined();
});

test("only human transcriptions tied to this record and object enter search", () => {
  const t: Transcript = {
    contributionType: "transcription", contribution: "Crossing the river", source: "communityMember",
    aiMachineGenerated: false, target: { naId: 10, objectId: "20" },
  };
  const record_transcription = [
    t, { ...t, contribution: "Unrelated", target: { naId: 11, objectId: "20" } },
    { ...t, contribution: "Detached", target: { naId: 10, objectId: "21" } },
    { ...t, contribution: "Machine", aiMachineGenerated: true },
    { ...t, contribution: "SSN 000-00-0000" },
  ];
  const { doc } = mapMember([{ record, record_transcription }], new Map()).get(10)!;
  expect(doc?.body?.data).toBe("Transcription (object 20)\nCrossing the river");
  expect(doc?.meta.transcriptionCount).toBe(1);
});
