import { cache, download } from "../_lib/common";
import { createHash } from "node:crypto";

type FileRef = { name: string; md5: string; count: number; start: string; end: string };
const root = "https://accessgudid.nlm.nih.gov/";

// Pin the NLM inventory for this run. Weekly ZIPs contain the original daily ZIPs.
export async function inventory() {
  const rss = process.env.GUDID_RSS
    ? await Bun.file(process.env.GUDID_RSS).text()
    : new TextDecoder().decode(await download(root + "download.rss"));
  const files: FileRef[] = [];
  for (const item of rss.split("<item>").slice(1)) {
    const m = item.match(
      /<title>(gudid_(?:full_release|daily_update|weekly_update)_(\d{8})(?:_(\d{8}))?\.zip)<\/title>/,
    );
    if (!m) continue;
    const count = Number(
      item.match(/contains ([\d,]+) Device Identifier Records?/i)?.[1].replaceAll(",", ""),
    );
    const md5 = item.match(/_([0-9a-f]{32})<\/guid>/)?.[1];
    if (!md5 || !Number.isSafeInteger(count) || count < 0) throw new Error("Incomplete release " + m[1]);
    files.push({ name: m[1], md5, count, start: m[2], end: m[3] || m[2] });
  }
  const full = files
    .filter((f) => f.name.startsWith("gudid_full"))
    .sort((a, b) => b.end.localeCompare(a.end))[0];
  const updates = files
    .filter((f) => !f.name.startsWith("gudid_full"))
    .sort((a, b) => a.start.localeCompare(b.start));
  if (!full?.count || !updates.length) throw new Error("Missing GUDID inventory");
  return { full, updates };
}

export async function archive(file: FileRef) {
  const path = cache + "/" + file.name;
  const saved = Bun.file(path);
  const bytes = (await saved.exists())
    ? await saved.bytes()
    : await download(root + "release_files/download/" + file.name);
  if (createHash("md5").update(bytes).digest("hex") !== file.md5)
    throw new Error("NLM checksum mismatch for " + file.name);
  if (!(await saved.exists())) await Bun.write(path, bytes);
  return path;
}

export async function dailyFiles(updates: FileRef[], since: string, loading: boolean) {
  const days = new Map<string, Uint8Array[]>();
  // A full release still needs its first day's updates. A saved daily cursor already includes that day.
  const pending = updates.filter(f => f.end > since || (loading && f.end === since));
  console.error("AccessGUDID update archives selected", pending.length, "since", since);
  for (const file of pending) {
    const path = await archive(file);

    const parts = file.name.startsWith("gudid_daily")
      ? new Map([[file.name, Bun.file(path)]])
      : await new Bun.Archive(await Bun.file(path).bytes()).files();
    let count = 0;
    for (const [name, daily] of parts) {
      const date = /^gudid_daily_update_(\d{8})\.zip$/.exec(name)?.[1];
      if (!date || date < file.start || date > file.end) throw new Error("Unexpected update " + name);
      const xml = [...(await new Bun.Archive(await daily.bytes()).files()).values()];
      if (!xml.length) throw new Error("Empty day");
      const chunks = [];
      for (const chunk of xml) {
        const bytes = await chunk.bytes();
        chunks.push(bytes);
        count += Number(new TextDecoder().decode(bytes.slice(0, 1500)).match(/<numberRecordXML>(\d+)</)?.[1]);
      }
      if (days.has(date) && !Bun.deepEquals(days.get(date), chunks))
        throw new Error("Conflicting update " + date);
      days.set(date, chunks);
    }
    if (count !== file.count) throw new Error("Update count mismatch " + file.name);
  }
  return days;
}
