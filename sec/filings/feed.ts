import { $ } from "bun";
import { rm, statfs } from "node:fs/promises";
import { buffer } from "node:stream/consumers";
import { crc32 } from "node:zlib";
import { openPromise } from "yauzl";
import { path, type Filing } from "./inventory";
import { permit, primary, usable } from "./source";

// A feed member may include exhibits, graphics and multiple documents.
// Only trust the first document if it matches the SEC primary filename.
export function report(f: Filing, submission: string) {
  const end = submission.indexOf("</DOCUMENT>");
  if (end < 0 || !f.filename) return;
  const first = submission.slice(0, end).replace(/\r\n?/g, "\n");
  const start = first.indexOf("<DOCUMENT>\n");
  if (start < 0) return;
  const header = first.slice(0, start);
  if (/^<ACCESSION-NUMBER>(.+)$/m.exec(header)?.[1] !== f.accession ||
      /^<FILING-DATE>(.+)$/m.exec(header)?.[1] !== f.filed.replaceAll("-", "")) return;
  const doc = first.slice(start);
  if (/^<TYPE>(.+)$/m.exec(doc)?.[1] !== f.form || /^<FILENAME>(.+)$/m.exec(doc)?.[1] !== f.filename) return;
  const raw = /<TEXT>([\s\S]*?)<\/TEXT>/i.exec(doc)?.[1].trim();
  if (!raw || raw.includes("\ufffd")) return;
  const text = primary(raw.replace(/^<XBRL>\s*|\s*<\/XBRL>$/gi, ""), f.form);
  if (typeof text === "string" && usable(text)) return text;
}

export async function readFeed(file: string, rows: Filing[]) {
  const wanted = new Map(rows.map(f => [f.accession + ".nc", f]));
  const texts = new Map<string, string>();
  const zip = await openPromise(file, { autoClose: false });
  try {
    for await (const entry of zip.eachEntry()) {
      const f = wanted.get(entry.fileName);
      if (!f || entry.uncompressedSize > 128 * 1024 * 1024) continue;
      const bytes = await buffer(await zip.openReadStreamPromise(entry));
      if (bytes.length !== entry.uncompressedSize || crc32(bytes) !== entry.crc32)
        throw Error("Invalid SEC feed member " + f.accession);
      const text = report(f, bytes.toString("utf8"));
      if (text) texts.set(f.accession, text);
    }
  } finally {
    zip.close();
  }
  return texts;
}

type Day = { filed: string; n: number };

async function download(day: Day) {
  // One or two missing reports rarely justify downloading a whole filing day.
  if (day.n < 64) return;
  const date = day.filed.replaceAll("-", "");
  const year = date.slice(0, 4);
  const quarter = Math.ceil(Number(date.slice(4, 6)) / 3);
  const url = "https://www.sec.gov/Archives/edgar/Feed/" + year + "/QTR" + quarter + "/" + date + ".zip";
  const file = path("feed-" + date + ".zip");
  const space = await statfs(path());
  if (space.bavail * space.bsize < 24 * 1024 ** 3) return;
  for (let attempt = 0; attempt < 2; attempt++) {
    await permit();
    const result = await $`curl -qfsS --max-time 480 --max-filesize 8589934592 -A "Corpus Sys hello@runcorpus.com" -w "%{http_code}" ${url} -o ${file}`.quiet().nothrow();
    if (!result.exitCode) return file;
    await rm(file, { force: true });
    const status = Number(result.stdout.toString());
    console.error("SEC feed unavailable", date, "HTTP", status, "curl", result.exitCode);
    if (status === 404) return;
    if (status === 403 || status === 429) await Bun.sleep(60000);
    else if (!attempt) await Bun.sleep(3000);
  }
}

// Overlap two daily downloads. Remove each ZIP before queuing its replacement.
// A missing day or unmatched primary falls back to the ordinary SEC reader.
export async function* feeds(days: Day[]) {
  const pending = days.slice(0, 2).map(download);
  try {
    for (const [i, day] of days.entries()) {
      const file = await pending[0];
      yield { ...day, file, i };
      if (file) await rm(file, { force: true });
      pending.shift();
      if (i + 2 < days.length) pending.push(download(days[i + 2]));
    }
  } finally {
    for (const task of pending) {
      const file = await task;
      if (file) await rm(file, { force: true });
    }
  }
}
