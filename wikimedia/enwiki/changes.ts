import { article, articleUrl } from "./articles";

type Params = Record<string, string>;
type Entry = {
  ns?: number;
  title?: string;
  timestamp: string;
  actionhidden?: boolean;
  suppressed?: boolean;
  params?: { target_ns: number; target_title: string };
};
type Page = {
  ns: number;
  title: string;
  missing?: boolean;
  redirect?: boolean;
  revisions?: { slots?: { main?: { content?: string } } }[];
};
type Result = {
  curtimestamp?: string;
  continue?: Params;
  query?: { recentchanges?: Entry[]; logevents?: Entry[]; pages?: Page[] };
  error?: { code: string; info: string };
  warnings?: unknown;
};
type Query = (params: Params) => Promise<Result>;

// All Action API calls are serial. Count response time toward the start interval.
let nextRequestAt = 0;
const maxRetries = 3;

const query: Query = async params => {
  const search = new URLSearchParams({ action: "query", format: "json", formatversion: "2", maxlag: "5", ...params });
  for (let attempt = 0; ; attempt++) {
    let started = performance.now();
    while (started < nextRequestAt) {
      await Bun.sleep(Math.ceil(nextRequestAt - started));
      started = performance.now();
    }
    nextRequestAt = started + 350;
    const backoff = 5000 * 2 ** attempt;
    const signal = AbortSignal.timeout(60_000);
    let response: Response | undefined;
    let data: Result;
    try {
      response = await fetch(`https://en.wikipedia.org/w/api.php?${search}`, {
        headers: { "User-Agent": "CorpusLibrary/1.0 (+https://github.com/runcorpus/library)", "Accept-Encoding": "gzip" },
        signal,
      });
      // The deadline also covers reading the body after headers arrive.
      data = response.ok ? await response.json() : {};
      if (!response.ok) await response.body?.cancel();
    } catch (cause) {
      const timedOut = signal.aborted || (cause instanceof Error &&
        (cause.name === "TimeoutError" || ("code" in cause && cause.code === "ETIMEDOUT")));
      if (!timedOut) throw cause;
      const operation = params.titles
        ? `revisions (batch of ${params.titles.split("|").length})`
        : params.letype ?? params.list;
      const phase = response ? "reading the body" : "waiting for headers";
      const message = `Wikipedia API ${operation} timed out ${phase} on attempt ${attempt + 1}`;
      if (attempt >= maxRetries) throw new Error(message, { cause });
      console.error(`${message}. Retrying in ${backoff / 1000}s.`);
      await Bun.sleep(backoff);
      continue;
    }
    if (attempt < maxRetries && (response.status === 429 || response.status >= 500 ||
      data.error?.code === "maxlag" || data.error?.code === "ratelimited")) {
      const retry = response.headers.get("retry-after") ?? "";
      const delay = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
      await Bun.sleep(Math.max(backoff, delay || 0));
      continue;
    }
    if (!response.ok) throw new Error(`Wikipedia API HTTP ${response.status}`);
    if (data.error) throw new Error(`Wikipedia API ${data.error.code}: ${data.error.info}`);
    if (data.warnings && !data.continue?.rvcontinue) {
      throw new Error(`Wikipedia API warning: ${JSON.stringify(data.warnings)}`);
    }
    // Wikimedia asks Action API clients to pause after expensive requests.
    if (performance.now() - started > 1000) await Bun.sleep(5000);
    return data;
  }
};

const edits = { list: "recentchanges", rcnamespace: "0", rctype: "edit|new", rcdir: "newer" };

async function* entries(request: Query, params: Params) {
  const field = params.list === "recentchanges" ? "recentchanges" : "logevents";
  const key = field === "recentchanges" ? "rccontinue" : "lecontinue";
  let next: Params | undefined;
  do {
    const result = await request({ ...params, ...next });
    const rows = result.query?.[field];
    if (!Array.isArray(rows)) throw new Error(`Missing Wikipedia ${field}`);
    yield* rows;
    if (result.continue && (!result.continue[key] || result.continue[key] === next?.[key])) {
      throw new Error(`Wikipedia ${field} continuation did not advance`);
    }
    next = result.continue;
  } while (next);
}

const hour = 3_600_000;

async function changedTitles(request: Query, from: number, cursor: number, target: number) {
  const start = iso(from);
  const end = iso(target);
  // The three lists are individually chronological, but a move or deletion
  // can predate an edit already seen in RecentChanges.
  const earliest = new Map<string, number>();
  const groups = Array.from({ length: Math.ceil((target - cursor) / hour) },
    (): { titles: string[]; lastSuppressedMove?: string } => ({ titles: [] }));
  function hourIndex(at: string) {
    const time = timestamp(at);
    if (time < from || time > target) throw new Error("Change outside the requested window");
    // Boundaries are inclusive. The first hour also owns the overlap.
    return Math.max(0, Math.ceil((time - cursor) / hour) - 1);
  }
  function add(ns: number | undefined, title: string | undefined, at: string) {
    if (!Number.isInteger(ns) || !title || typeof title !== "string") throw new Error("Missing Wikipedia title");
    if (ns !== 0) return;
    const index = hourIndex(at);
    const previous = earliest.get(title);
    if (previous === undefined || index < previous) earliest.set(title, index);
  }
  for await (const row of entries(request, {
    ...edits, rcstart: start, rcend: end, rcprop: "title|timestamp", rclimit: "500",
  })) add(row.ns, row.title, row.timestamp);

  // Moves can originate outside the article namespace. The delete log also
  // includes restorations. Always resolve current titles before deleting.
  const logs = { list: "logevents", lestart: start, leend: end, ledir: "newer", lelimit: "500" };
  for await (const row of entries(request, { ...logs, letype: "move", leprop: "title|details|type|timestamp" })) {
    // Wikipedia can withhold both titles with or without the suppression flag.
    if (row.actionhidden === true && row.title === undefined && row.params === undefined) {
      groups[hourIndex(row.timestamp)].lastSuppressedMove = row.timestamp;
      const visibility = row.suppressed ? "Suppressed" : "Hidden";
      console.error(`${visibility} Wikipedia move at ${row.timestamp}. Pending monthly title reconciliation.`);
      continue;
    }
    if (row.actionhidden && !row.params) throw new Error("Hidden Wikipedia move. Cannot verify both titles.");
    add(row.ns, row.title, row.timestamp);
    if (!row.params) throw new Error(`Move without a destination: ${row.title}`);
    add(row.params.target_ns, row.params.target_title, row.timestamp);
  }
  for await (const row of entries(request, { ...logs, letype: "delete", lenamespace: "0", leprop: "title|type|timestamp" })) {
    if (row.actionhidden && !row.title) throw new Error("Hidden Wikipedia deletion. Cannot verify the title.");
    add(row.ns, row.title, row.timestamp);
  }
  for (const [title, index] of earliest) groups[index].titles.push(title);
  return groups;
}

function* batches(titles: string[]) {
  let batch: string[] = [];
  let size = 0;
  for (const title of titles) {
    const length = encodeURIComponent(title).length + 3;
    if (batch.length === 50 || size + length > 6000) {
      yield batch;
      batch = [];
      size = 0;
    }
    batch.push(title);
    size += length;
  }
  if (batch.length) yield batch;
}

async function currentPages(request: Query, batch: string[]): Promise<Page[]> {
  // Keep redirects at their original titles. Large articles can exhaust the
  // response size limit before the title limit, so retry smaller groups.
  const result = await request({
    titles: batch.join("|"), prop: "info|revisions", rvslots: "main", rvprop: "content",
  });
  if (result.continue?.rvcontinue && batch.length > 1) {
    const mid = Math.floor(batch.length / 2);
    const left = await currentPages(request, batch.slice(0, mid));
    return left.concat(await currentPages(request, batch.slice(mid)));
  }
  const pages = result.query?.pages;
  if (!Array.isArray(pages) || result.continue) throw new Error("Incomplete Wikipedia page batch");
  return pages;
}

export async function* reconcile(titles: string[], request: Query = query) {
  // One request at a time. Start the next while parsing and ingesting
  // this batch, and surface its failure before advancing the checkpoint.
  const queue = batches(titles);
  function load() {
    const next = queue.next();
    if (next.done) return;
    const batch = next.value;
    return currentPages(request, batch).then(pages => ({ batch, pages }), error => ({ error }));
  }
  let pending = load();
  while (pending) {
    const result = await pending;
    if ("error" in result) throw result.error;
    pending = load();
    const { batch, pages } = result;
    const byTitle = new Map(pages.map(page => [page.title, page]));
    for (const title of batch) {
      const page = byTitle.get(title);
      if (!page || page.ns !== 0) throw new Error(`Missing response for ${title}`);
      const remove = { op: "delete", url: articleUrl(title) };
      if (page.missing === true || page.redirect === true) {
        yield remove;
        continue;
      }
      const text = page.revisions?.[0]?.slots?.main?.content;
      if (typeof text !== "string") throw new Error(`Missing revision text for ${title}`);
      yield article(title, text) ?? remove;
    }
    // STREAM sends pending documents before a label. Bound daemon input
    // to one API batch without committing data or moving the cursor.
    if (pending) yield { op: "label", labels: {} };
  }
}

function iso(ms: number) {
  return new Date(ms).toISOString().replace(".000Z", "Z");
}

function timestamp(value?: string) {
  const ms = Date.parse(value ?? "");
  if (!Number.isFinite(ms) || iso(ms) !== value) throw new Error(`Invalid Wikipedia timestamp: ${value}`);
  return ms;
}

export async function discover(baseline: string, through: string, request: Query = query, maxMinutes?: number) {
  const cutoff = timestamp(baseline);
  const cursor = timestamp(through);
  if (maxMinutes !== undefined && (!Number.isSafeInteger(maxMinutes) || maxMinutes < 1)) {
    throw new Error("WIKI_CHANGE_MINUTES must be a positive integer");
  }
  const probe = await request({ ...edits, curtimestamp: "1", rclimit: "1", rcprop: "timestamp" });
  const oldest = timestamp(probe.query?.recentchanges?.[0]?.timestamp);
  const now = timestamp(probe.curtimestamp);
  if (cursor < cutoff || cursor > now) throw new Error("Invalid English Wikipedia change cursor");
  if (cursor < oldest) throw new Error("RecentChanges no longer covers this cursor. Rebuild from a newer dump.");

  // Freeze the upper bound using server time. Allow for replication lag and
  // replay one minute on restart. The cursor tracks discovery, not revision age.
  const target = Math.min(now - 120_000, maxMinutes ? cursor + maxMinutes * 60_000 : Infinity);
  if (cursor >= target) return [];
  console.error(`Wikipedia change window: ${through} to ${iso(target)}`);
  const start = Math.max(cutoff, oldest, cursor - 60_000);
  // Resolve each title once, in its first affected hour. A checkpoint can
  // only cover an hour after every title touched by then has been handled.
  const groups = await changedTitles(request, start, cursor, target);
  return groups.map((group, index) => ({
    from: iso(cursor + index * hour),
    through: iso(Math.min(cursor + (index + 1) * hour, target)),
    ...group,
  }));
}

type Window = Awaited<ReturnType<typeof discover>>[number];

export async function* applyWindow(window: Window, request: Query = query) {
  yield* reconcile(window.titles.sort(), request);
  console.error(`Wikipedia through ${window.through}: ${window.titles.length} distinct titles`);
  const labels: Record<string, string> = { "source.updated_through": window.through };
  if (window.lastSuppressedMove) labels["source.last_suppressed_move"] = window.lastSuppressedMove;
  yield { op: "label", labels };
}

export async function* catchUp(baseline: string, through: string, request: Query = query, maxMinutes?: number) {
  const windows = await discover(baseline, through, request, maxMinutes);
  for (const [index, window] of windows.entries()) {
    yield* applyWindow(window, request);
    window.titles.length = 0;
    if (index + 1 < windows.length) yield { op: "flush" };
  }
}
