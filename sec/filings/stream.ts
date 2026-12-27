import { $ } from "bun";
import { copyFile, rename, rm } from "node:fs/promises";
import { titleFor } from "../shared";
import { archived, manifest, readShard, revision } from "./archive";
import { inventory, openCatalog, path, urlFor, type Filing } from "./inventory";
import { feeds, readFeed } from "./feed";
import { fromSEC, usable } from "./source";

type Catalog = ReturnType<typeof openCatalog>;
type Context = { sha256: string; labels: Record<string, string> };
const current = path("current.sqlite");
const baseline = path("state", "baseline.sqlite");
const journal = path("coverage.sqlite");
const mapping = "filings/1/" + revision;
let derived = 0, shortened = 0, notices = 0;

export function documentFor(f: Filing, content: string | null | { missing: string }) {
  let text = typeof content === "string" ? content : null;
  const { accession, form, filed, cik, issuer, period, items, size, accepted } = f;
  const suffix = " · " + form + " · " + filed;
  const title = titleFor(issuer, suffix);
  const kind = form === "8-K" ? "Current" : form === "10-K" ? "Annual" : "Quarterly";
  const when = period ? (form === "8-K" ? " dated " : " for the period ended ") + period : "";
  const paper = text !== null && /generated as part of a paper submission/i.test(text);
  const notice = content === null ? "SEC primary text section is empty. " :
    typeof content === "object" ? content.missing + " " : paper ? "SEC paper filing notice. " : "";
  const description = notice + kind + " report" + when + ". SEC accession " + accession + ".";
  if (!issuer || (text !== null && !usable(text)) || !/^\d{10}-\d\d-\d{6}$/.test(accession) ||
      [title, description].some(s => !s.trim() || Array.from(s).length > 255 || /[\p{Cc}]/u.test(s)))
    throw Error("Invalid SEC document " + accession);
  // Legacy fixed-width loan tables can exceed the V1 stored-body limit.
  // Collapse horizontal padding only. Keep every line and every field.
  if (text !== null && Buffer.byteLength(text) > 16 * 1024 * 1024) {
    text = text.replace(/[ \t]{2,}/g, " ");
    if (Buffer.byteLength(text) > 16 * 1024 * 1024)
      throw Error("Filing exceeds stored body limit after removing padding " + accession);
    console.error("Normalized fixed-width padding", accession, Buffer.byteLength(text));
  }
  if (text === null) console.error("No body", accession, notice);
  derived++;
  if (paper) notices++;
  if (title !== issuer + suffix) shortened++;
  return {
    url: urlFor(f),
    meta: { title, description, accession, form, filed, cik, issuer,
      ...(period && { period }), ...(items && { items }), ...(size && { submissionBytes: size }),
      ...(accepted && { accepted }), ...(paper && { paper: true }) },
    ...(text !== null && { body: { filetype: "txt", data_type: "text/plain", data: text } }),
  };
}

let buffer = "";
async function emit(record: unknown, end = false) {
  buffer += JSON.stringify(record) + "\n";
  if (end || buffer.length >= 262144) {
    await Bun.stdout.write(buffer);
    buffer = "";
  }
}

function version(db: Catalog) {
  return db.query<{ digest: string; total: number }, []>("SELECT * FROM version").get()!;
}

async function checkpoint(digest: string, phase: string, cursor: string, count: number) {
  await emit({ op: "label", labels: { "source.mapping": mapping, "source.snapshot": digest,
    "source.phase": phase, "source.cursor": cursor, "source.count": String(count) } }, true);
  if (phase !== "done") await emit({ op: "flush" }, true);
  console.error(phase, cursor, count, "documents");
}

async function fetchRows(rows: Filing[], texts?: Map<string, string>) {
  // Refill one slot at a time. Keep at most eight responses in memory
  // and emit in accession order, even when later requests finish first.
  const read = (f: Filing) => Promise.resolve(texts?.get(f.accession) ?? fromSEC(f)).then(
    content => ({ content }),
    error => ({ error }),
  );
  const pending = rows.slice(0, 8).map(read);
  for (const [i, row] of rows.entries()) {
    const result = await pending.shift()!;
    if ("error" in result) throw result.error;
    await emit(documentFor(row, result.content));
    if (i + 8 < rows.length) pending.push(read(rows[i + 8]));
  }
}

export async function initial(db: Catalog, labels: Context["labels"]) {
  const { digest, total } = version(db);
  const phase = labels["source.phase"];
  const cursor = labels["source.cursor"];
  if (phase && (labels["source.snapshot"] !== digest || !await Bun.file(journal).exists()))
    throw Error("Restore the pinned inventory and coverage journal to resume");
  if (!phase) await rm(journal, { force: true });
  const seen = openCatalog(journal);
  seen.exec("CREATE TABLE IF NOT EXISTS seen(accession TEXT PRIMARY KEY, shard INTEGER) WITHOUT ROWID");
  const find = db.query<Filing, [string]>("SELECT * FROM filings WHERE accession=?");
  const mark = seen.prepare("INSERT OR IGNORE INTO seen VALUES (?,?)");
  let count = 0;
  if (phase !== "sec") {
    const shards = await manifest();
    const start = phase ? Number(cursor) : 0;
    if (!Number.isSafeInteger(start) || start < 0 || start > shards.length) throw Error("Bad archive cursor");
    // A killed reader may have committed its journal ahead of the daemon's flush.
    seen.run("DELETE FROM seen WHERE shard>=?", [start]);
    count = seen.query<{n:number},[]>("SELECT count(*) n FROM seen").get()!.n;
    if (count !== Number(labels["source.count"] ?? 0)) throw Error("Incomplete archive coverage journal");
    for (let i = start; i < shards.length; i++) {
      const shard = shards[i];
      const rows = await readShard(shard);
      seen.exec("BEGIN");
      for (const row of rows) {
        const id = row["metadata_accession-number"];
        const f = typeof id === "string" && find.get(id);
        if (!f || !shard.rfilename.startsWith(f.form + "/")) continue;
        const text = archived(f, row);
        if (!text || !mark.run(f.accession, i).changes) continue;
        await emit(documentFor(f, text));
        count++;
      }
      seen.exec("COMMIT");
      rows.length = 0;
      await checkpoint(digest, "archive", String(i + 1), count);
      Bun.gc(true);
    }
  }
  seen.close();
  db.run("ATTACH DATABASE ? AS coverage", [journal]);
  db.exec(`CREATE TEMP TABLE gaps AS SELECT f.* FROM filings f LEFT JOIN coverage.seen s USING(accession)
    WHERE s.accession IS NULL;
    CREATE INDEX gaps_by_date ON gaps(filed,accession)`);
  const after = phase === "sec" ? cursor : "";
  const remaining = db.query<{n:number},[string]>("SELECT count(*) n FROM gaps WHERE filed>?").get(after)!.n;
  count = phase === "sec" ? Number(labels["source.count"]) : count;
  if (count + remaining !== total) throw Error("SEC cursor and covered accessions disagree");
  console.error("SEC fallback", remaining, "of", total);
  const quarter = (date: string) => date.slice(0, 4) + "-" + Math.ceil(Number(date.slice(5, 7)) / 3);
  const day = db.query<Filing,[string]>("SELECT * FROM gaps WHERE filed=? ORDER BY accession");
  const days = db.query<{filed:string; n:number},[string]>("SELECT filed, count(*) n FROM gaps WHERE filed>? GROUP BY filed ORDER BY filed").all(after);
  for await (const { filed, file, i } of feeds(days)) {
    const rows = day.all(filed);
    const texts = file ? await readFeed(file, rows).catch(error => {
      console.error("Unreadable daily feed, using individual SEC filings", filed, String(error));
      return undefined;
    }) : undefined;
    if (texts) console.error("SEC daily feed", filed, texts.size, "of", rows.length);
    await fetchRows(rows, texts);
    count += rows.length;
    // Sparse historical repairs follow master-index quarters. After the
    // archive cutoff, checkpoint whole filing days instead.
    if (count < total && (filed >= "2025-07-01" || quarter(filed) !== quarter(days[i + 1].filed)))
      await checkpoint(digest, "sec", filed, count);
  }
  if (count !== total) throw Error("Missing SEC documents");
}

// On a cold Actions runner, reconstruct the previous inventory from the pinned
// snapshot's metadata. Do not download stored bodies or replay the archive.
async function previous(db: Catalog, { sha256, labels }: Context) {
  const expected = labels["source.snapshot"];
  if (await Bun.file(baseline).exists()) {
    const prior = openCatalog(baseline);
    const match = version(prior).digest === expected;
    prior.close();
    if (match) {
      db.run("ATTACH DATABASE ? AS history", [baseline]);
      db.exec("CREATE TEMP VIEW old AS SELECT * FROM history.filings");
      return;
    }
  }
  db.exec("CREATE TEMP TABLE old AS SELECT * FROM filings LIMIT 0; CREATE UNIQUE INDEX by_id ON old(accession)");
  const add = db.prepare("INSERT INTO old VALUES(?,?,?,?,?,?,?,?,?,?)");
  let cursor = "", count = 0;
  do {
    const args = cursor ? ["--cursor", cursor] : [];
    const page = await $`corpus scan ${sha256} --meta --json --limit 4096 ${args}`.json();
    db.transaction(() => {
      for (const { url, meta: m } of page.items) {
        const filename = url.endsWith("/" + m.accession + ".txt") ? "" : decodeURIComponent(url.split("/").at(-1));
        if (urlFor({ ...m, filename }) !== url) throw Error("Cannot recover " + url);
        add.run(m.accession, m.form, m.filed, m.cik, m.issuer, filename, m.period || "", m.items || "",
          m.submissionBytes || 0, m.accepted || "");
        count++;
      }
    })();
    cursor = page.cursor;
  } while (cursor);
  if (count !== Number(labels["source.count"])) throw Error("Incomplete baseline scan");
}

export async function delta(db: Catalog, ctx: Context) {
  await previous(db, ctx);
  const removed = db.query<Filing, []>("SELECT * FROM old EXCEPT SELECT * FROM filings");
  const currentRow = db.query<Filing,[string]>("SELECT * FROM filings WHERE accession=?");
  let deleted = 0;
  for (const f of removed.iterate()) {
    const replacement = currentRow.get(f.accession);
    if (!replacement || urlFor(replacement) !== urlFor(f)) {
      await emit({ op: "delete", url: urlFor(f) });
      deleted++;
    }
  }
  const changed = db.query<Filing, []>("SELECT * FROM filings EXCEPT SELECT * FROM old ORDER BY accession");
  let batch: Filing[] = [];
  for (const f of changed.iterate()) {
    batch.push(f);
    if (batch.length === 8) { await fetchRows(batch); batch = []; }
  }
  await fetchRows(batch);
  console.error("Incremental SEC changes", derived, "deleted", deleted);
}

export async function build(ctx: Context) {
  const { sha256, labels } = ctx;
  const fresh = sha256 === "0".repeat(64);
  const phase = fresh ? undefined : labels["source.phase"];
  if (!/^[a-f0-9]{64}$/.test(sha256) || (!fresh && (labels["source.mapping"] !== mapping ||
    !["archive", "sec", "done"].includes(phase!)))) throw Error("Invalid filings baseline");
  if (process.env.GITHUB_ACTIONS === "true" && phase !== "done")
    throw Error("Nightly updates require a completed sec/filings snapshot");
  if (fresh || phase === "done") {
    await import("../edgar/download");
    await inventory();
  }
  if (!await Bun.file(current).exists()) throw Error("Missing pinned inventory");
  const db = openCatalog(current);
  const { digest, total } = version(db);
  if (phase !== "done" || labels["source.snapshot"] !== digest) {
    if (phase === "done") await delta(db, ctx);
    else await initial(db, fresh ? {} : labels);
    await checkpoint(digest, "done", "complete", total);
  }
  db.close();
  await copyFile(current, baseline + ".tmp");
  await rename(baseline + ".tmp", baseline);
  const stats = { native: 0, derived, missing: 0 };
  console.error(JSON.stringify({ title: { ...stats, shortened }, description: stats, notices, total }));
}

if (import.meta.main) await build(JSON.parse(await Bun.stdin.text()));
