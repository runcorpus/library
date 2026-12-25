import { appendFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { selectDescription, type FeedItem } from "./feed";
import { resolveStoreDir } from "./feed/poll";
import { isWindowName, prepareWindow, savedUrlVersion, windows } from "./stream";

function counts() {
  return {
    documents: 0, summary: 0, content: 0, fallback: 0, substantive: 0,
    keywords: 0, photoCredit: 0, boilerplate: 0, repeated: 0, titleCopy: 0, short: 0,
    skipped: 0, missingTitle: 0, missingDescription: 0,
  };
}
type Counts = ReturnType<typeof counts>;

function normalize(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

// These are review signals, not relevance judgments. Flags can overlap.
// Repeated descriptions are compared across URLs after case and punctuation normalization.
export function evaluateDescriptions(items: FeedItem[]) {
  const total = counts();
  const publishers = new Map<string, Counts>();
  const seen = new Map<string, Counts>();
  const repeated = new Set<string>();
  for (const item of items) {
    const host = new URL(item.url).hostname.replace(/^www\./, "");
    const publisher = publishers.get(host) ?? counts();
    publishers.set(host, publisher);
    const { title, description, origin, usedTopics } = selectDescription(item);
    if (!title || !description) {
      for (const c of [total, publisher]) {
        c.skipped++;
        if (!title) c.missingTitle++;
        if (!description) c.missingDescription++;
      }
      continue;
    }

    const key = normalize(description);
    const prior = seen.get(key);
    if (!prior) seen.set(key, publisher);
    else if (!repeated.has(key)) {
      // Count the first occurrence too, including when it belongs to a different publisher.
      prior.repeated++;
      total.repeated++;
      repeated.add(key);
    }

    const titleCopy = key === normalize(title);
    const short = key.split(" ").length < 6;
    const photoCredit = /^(?:\(?photo(?:graph)?(?: credit| by)?\s*[:/]|(?:file )?photo by |image credit\s*:|©|getty images\b)/i.test(description)
      || (!!item.caption && key === normalize(item.caption));
    const boilerplate = /^(?:read (?:more|the full)|click here|sign (?:in|up)\b|subscribe\b|get caught up\b|the post .+ appeared first on\b)/i.test(description);
    const lead = description.split(" · ", 1)[0]!;
    const parts = lead.split(/[,;|]/);
    const keywords = usedTopics
      || (parts.length >= 3 && parts.every(part => part.trim().split(/\s+/).length <= 4) && !/[.!?]/.test(lead));

    for (const c of [total, publisher]) {
      c.documents++;
      c[origin]++;
      if (prior) c.repeated++;
      if (titleCopy) c.titleCopy++;
      if (short) c.short++;
      if (photoCredit) c.photoCredit++;
      if (boilerplate) c.boilerplate++;
      if (keywords) c.keywords++;
      if (origin !== "fallback" && !short && !titleCopy && !photoCredit && !boilerplate && !keywords) c.substantive++;
    }
  }
  return { total, publishers: Object.fromEntries(publishers) };
}

type Snapshot = { ref: string; sha256: string; labels: Record<string, string> };
type Result = ReturnType<typeof evaluateDescriptions> & {
  tag: string;
  snapshot?: string;
  labels: Record<string, string>;
};

function summary(results: Result[]) {
  const percent = (n: number, total: number) => total ? (100 * n / total).toFixed(1) + "%" : "—";
  const lines = [
    "## News description quality",
    "",
    `Feed cutoff in UTC for ${results[0]!.tag} is ${results[0]!.labels["source.as_of"]}.`,
    "",
    "| Window | Documents | Likely substantive | Summary | Article text | Metadata fallback | Skipped | Missing title | Missing description |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
  ];
  for (const { tag, total: c } of results) {
    lines.push([
      "", tag, c.documents, percent(c.substantive, c.documents), c.summary, c.content,
      `${c.fallback} (${percent(c.fallback, c.documents)})`, c.skipped, c.missingTitle, c.missingDescription, "",
    ].join(" | ").trim());
  }
  lines.push("", "Flags may overlap. Repeated text includes the first occurrence and may reflect syndication.", "",
    "| Window | Tags or keyword lists | Photo credits | Boilerplate | Repeated | Title copies | Under six words |",
    "|---|---:|---:|---:|---:|---:|---:|");
  for (const { tag, total: c } of results) {
    lines.push(`| ${tag} | ${c.keywords} | ${c.photoCredit} | ${c.boilerplate} | ${c.repeated} | ${c.titleCopy} | ${c.short} |`);
  }
  const focus = results.find(r => r.tag === "thisweek") ?? results[0]!;
  const gaps = Object.entries(focus.publishers).filter(([, c]) => c.fallback)
    .sort(([a, x], [b, y]) => y.fallback - x.fallback || a.localeCompare(b)).slice(0, 10);
  if (gaps.length) {
    lines.push("", `### Most metadata fallbacks in ${focus.tag}`, "",
      "| Publisher host | Documents | Fallbacks | Likely substantive |", "|---|---:|---:|---:|");
    for (const [host, c] of gaps) {
      lines.push(`| \`${host}\` | ${c.documents} | ${c.fallback} | ${percent(c.substantive, c.documents)} |`);
    }
  }
  lines.push("", "Likely substantive means at least six words of summary or article text, excluding detected keywords, credits, boilerplate and title copies. Repetition is reported separately.", "");
  return lines.join("\n");
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    store: { type: "string" }, now: { type: "string" }, tag: { type: "string" },
    published: { type: "boolean" }, out: { type: "string" },
  } });
  if (values.published && values.now) throw new Error("--published uses the saved cutoff for each window");
  const snapshots: Snapshot[] = values.published ? (await Bun.$`corpus list --json`.json()).items : [];
  const store = resolveStoreDir(values.store);
  const now = new Date(values.now ?? Date.now());
  const results: Result[] = [];
  for (const tag of values.tag ? [values.tag] : Object.keys(windows)) {
    if (!isWindowName(tag)) throw new Error(`Invalid window: ${tag}`);
    const snapshot = snapshots.find(s => s.ref === "_/news:" + tag);
    if (values.published && !snapshot) throw new Error(`Missing published tag: ${tag}`);
    const asOf = snapshot ? new Date(snapshot.labels["source.as_of"]) : now;
    const version = snapshot && savedUrlVersion(snapshot.labels);
    const batch = await prepareWindow(tag, store, asOf, {}, process.env.NEWS_STORE_COMMIT, version);
    if (snapshot) {
      const keys = ["source.commit", "source.urls_sha256", "window"] as const;
      if (!batch.labels["source.commit"] || keys.some(key => batch.labels[key] !== snapshot.labels[key])) {
        throw new Error(`Feed history does not match ${tag}`);
      }
    }
    results.push({ tag, snapshot: snapshot?.sha256, labels: batch.labels, ...evaluateDescriptions(batch.items) });
  }
  const report = { version: 1, revision: process.env.GITHUB_SHA, windows: results };
  if (values.out) await Bun.write(values.out, JSON.stringify(report) + "\n");
  const markdown = summary(results);
  console.log(markdown);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, markdown);
}
