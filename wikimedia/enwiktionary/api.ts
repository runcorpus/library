type Params = Record<string, string>;
type Entry = {
  ns?: number;
  title?: string;
  timestamp: string;
  actionhidden?: boolean;
  params?: { target_ns: number; target_title: string };
};
type Page = {
  ns: number;
  pageid: number;
  title: string;
  missing?: boolean;
  redirect?: boolean;
  revisions?: { revid: number; slots?: { main?: { content?: string } } }[];
};
type Result = {
  curtimestamp?: string;
  continue?: Params;
  query?: { recentchanges?: Entry[]; logevents?: Entry[]; pages?: Page[] };
  error?: { code: string; info: string };
  warnings?: unknown;
};
export type Query = (params: Params) => Promise<Result>;

// All Action API calls are serial. Count response time toward the start interval.
let nextRequestAt = 0;
const maxRetries = 3;

export const query: Query = async params => {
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
      response = await fetch(`https://en.wiktionary.org/w/api.php?${search}`, {
        headers: { "User-Agent": "CorpusLibrary/1.0 (+https://github.com/runcorpus/library)", "Accept-Encoding": "gzip" },
        signal,
      });
      // The deadline also covers reading the body after headers arrive.
      data = response.ok ? await response.json() : {};
      if (!response.ok) await response.body?.cancel();
    } catch (cause) {
      // A reset may interrupt the body after successful response headers.
      if (!signal.aborted && !(cause instanceof Error)) throw cause;
      const operation = params.titles
        ? `revisions (batch of ${params.titles.split("|").length})`
        : params.letype ?? params.list;
      const phase = response ? "reading the body" : "waiting for headers";
      const message = `Wiktionary API ${operation} failed ${phase} on attempt ${attempt + 1}`;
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
    if (!response.ok) throw new Error(`Wiktionary API HTTP ${response.status}`);
    if (data.error) throw new Error(`Wiktionary API ${data.error.code}: ${data.error.info}`);
    if (data.warnings && !data.continue?.rvcontinue) {
      throw new Error(`Wiktionary API warning: ${JSON.stringify(data.warnings)}`);
    }
    // Wikimedia asks Action API clients to pause after expensive requests.
    if (performance.now() - started > 1000) await Bun.sleep(5000);
    return data;
  }
};

export const edits = { list: "recentchanges", rcnamespace: "0|100|116|118", rctype: "edit|new", rcdir: "newer" };

export async function* list(request: Query, params: Params) {
  const field = params.list === "recentchanges" ? "recentchanges" : "logevents";
  const key = field === "recentchanges" ? "rccontinue" : "lecontinue";
  let next: Params | undefined;
  do {
    const result = await request({ ...params, ...next });
    const rows = result.query?.[field];
    if (!Array.isArray(rows)) throw new Error(`Missing Wiktionary ${field}`);
    yield* rows;
    if (result.continue && (!result.continue[key] || result.continue[key] === next?.[key])) {
      throw new Error(`Wiktionary ${field} continuation did not advance`);
    }
    next = result.continue;
  } while (next);
}
