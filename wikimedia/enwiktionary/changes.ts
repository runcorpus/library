import { edits, list, query, type Query } from "./api";
import { included } from "./dump";
import { entries, type Page } from "./entry";

export const namespaces = new Map([[0, ""], [100, "Appendix:"], [116, "Sign gloss:"], [118, "Reconstruction:"]]);

function instant(value?: string) {
  const time = Date.parse(value ?? "");
  if (!Number.isFinite(time) || iso(time) !== value) throw new Error("Invalid Wiktionary change timestamp");
  return time;
}

const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");

export function position(labels: Record<string, string>) {
  const date = labels["source.snapshot"];
  if (labels["source.complete"] !== "true" || labels["source.parser"] !== "enwiktionary/3"
    || !/^\d{8}$/.test(date)) throw new Error("Expected a completed Wiktionary dump");
  const baseline = date.replace(/(\d{4})(\d\d)(\d\d)/, "$1-$2-$3T00:00:00Z");
  const from = labels["source.updated_through"] ?? baseline;
  if (instant(from) < instant(baseline)) throw new Error("Cursor predates the dump");
  return { from, baseline };
}

// Allow for replication lag, overlap the last minute and never step over an
// expired feed. A retry resolves both ends of every move to their current state.
export async function discover(labels: Record<string, string>, request: Query = query) {
  const { from, baseline } = position(labels);
  const probe = await request({ ...edits, curtimestamp: "1", rclimit: "1", rcprop: "timestamp" });
  const oldest = instant(probe.query?.recentchanges?.[0]?.timestamp);
  const now = instant(probe.curtimestamp);
  const cursor = instant(from);
  if (cursor < oldest || cursor > now) throw new Error("Cursor outside RecentChanges. Check the clock or load a newer dump.");
  const upper = Math.min(now - 120_000, cursor + 48 * 3600_000);
  if (upper <= cursor) return;
  const start = iso(Math.max(oldest, instant(baseline), cursor - 60_000));
  const through = iso(upper);
  const titles = new Set<string>();
  function add(ns?: number, title?: string) {
    if (ns === undefined || !title) throw new Error("Missing Wiktionary change title");
    if (namespaces.has(ns)) titles.add(title);
  }
  const logs = { list: "logevents", lestart: start, leend: through, ledir: "newer", lelimit: "500" };
  const params = [
    { ...edits, rcstart: start, rcend: through, rcprop: "title|timestamp", rclimit: "500" },
    { ...logs, letype: "move", leprop: "title|timestamp|details" },
    { ...logs, letype: "delete", leprop: "title|timestamp" },
  ];
  let hidden: string | undefined;
  for (const source of params) {
    for await (const row of list(request, source)) {
      instant(row.timestamp);
      if (row.timestamp < start || row.timestamp > through) throw new Error("Event outside change window");
      if (row.actionhidden && !row.title && !row.params) {
        // Suppressed names cannot be looked up. The monthly inventory repairs them.
        if (!hidden || hidden < row.timestamp) hidden = row.timestamp;
        continue;
      }
      add(row.ns, row.title);
      if ("letype" in source && source.letype === "move") add(row.params?.target_ns, row.params?.target_title);
    }
  }
  return { titles, labels: { "source.updated_through": through,
    ...(hidden ? { "source.last_hidden_event": hidden } : {}) } };
}

export type Current = { title: string; page?: Page };

async function* resolve(titles: string[], request: Query): AsyncGenerator<Current> {
  const data = await request({ titles: titles.join("|"), prop: "info|revisions", rvslots: "main", rvprop: "ids|content" });
  if (data.continue?.rvcontinue && titles.length > 1) {
    const mid = Math.floor(titles.length / 2);
    yield* resolve(titles.slice(0, mid), request);
    yield* resolve(titles.slice(mid), request);
    return;
  }
  if (data.continue || !Array.isArray(data.query?.pages)) throw new Error("Incomplete Wiktionary response");
  const pages = new Map(data.query.pages.map(p => [p.title, p]));
  for (const title of titles) {
    const row = pages.get(title);
    if (!row || !namespaces.has(row.ns)) throw new Error("Missing Wiktionary response for " + title);
    if (row.missing || row.redirect) { yield { title }; continue; }
    const rev = row.revisions?.[0];
    const text = rev?.slots?.main?.content;
    if (!rev || typeof text !== "string" || !Number.isSafeInteger(row.pageid) || !Number.isSafeInteger(rev.revid)) {
      throw new Error("Invalid Wiktionary revision for " + title);
    }
    yield { title, page: included(row.ns, title, text) ? { title, page: row.pageid, revision: rev.revid, text } : undefined };
  }
}

export async function* current(titles: Iterable<string>, request: Query = query) {
  let batch: string[] = [], size = 0;
  for (const title of titles) {
    const bytes = encodeURIComponent(title).length + 3;
    if (batch.length === 50 || size + bytes > 6000) {
      yield* resolve(batch, request);
      batch = [];
      size = 0;
    }
    batch.push(title);
    size += bytes;
  }
  if (batch.length) yield* resolve(batch, request);
}

// A changed page replaces its entire set of language URLs. A missing page,
// redirect or newly excluded title has an empty replacement set.
export function* replace(previous: Set<string>, page?: Page) {
  const obsolete = new Set(previous);
  if (page) {
    for (const { count, language, ...doc } of entries(page)) {
      obsolete.delete(doc.url);
      yield doc;
    }
  }
  for (const url of obsolete) yield { op: "delete" as const, url };
}
