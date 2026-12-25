import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { metadataCounts, MissingNewsMetadata, toDocument, URL_VERSION, type FeedItem, type UrlVersion } from "./feed";
import { readWindow, resolveStoreDir } from "./feed/poll";

export const windows = {
  today: { hours: 24, label: "24h" },
  thisweek: { hours: 168, label: "7d" },
  thismonth: { hours: 720, label: "30d" },
} as const;
type WindowName = keyof typeof windows;

export function isWindowName(tag: string | undefined): tag is WindowName {
  return tag !== undefined && Object.hasOwn(windows, tag);
}

type Labels = Record<string, string>;
const gitId = /^[0-9a-f]{40}$/;

function urlDigest(items: FeedItem[]): string {
  // Hash only membership. An updated headline doesn't change the deletion set.
  const urls = items.map(({ url }) => url).sort();
  return Bun.SHA256.hash(JSON.stringify(urls), "hex");
}

// Snapshots before version 2 still have separate RSS and sitemap URL keys.
export function savedUrlVersion(labels: Labels): UrlVersion {
  const version = labels["source.url_version"] ?? "1";
  if (version !== "1" && version !== URL_VERSION) throw new Error(`Unknown News URL version: ${version}`);
  return version;
}

async function archivedWindow(store: string, commit: string, hours: number, asOf: Date, version: UrlVersion) {
  if (!gitId.test(commit)) throw new Error("Invalid saved feed-store commit");
  // Never fall back to the public Library checkout for a private checkpoint.
  if (!existsSync(join(store, ".git"))) throw new Error("Restore the news-cache checkout to resume this window");
  const dir = await mkdtemp(join(tmpdir(), "news-history-"));
  try {
    const local = await Bun.$`git -C ${store} cat-file -e ${commit + "^{commit}"}`.quiet().nothrow();
    if (local.exitCode !== 0) await Bun.$`git -C ${store} fetch --depth=1 origin ${commit}`.quiet();
    await Bun.$`git -C ${store} archive ${commit} | tar -x -C ${dir}`.quiet();
    return await readWindow(dir, hours, asOf, version);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function prepareWindow(
  tag: WindowName,
  store: string,
  now: Date,
  labels: Labels,
  commit = "",
  version: UrlVersion = URL_VERSION,
) {
  const { hours, label } = windows[tag];
  if (labels.window && labels.window !== label) throw new Error("Cannot resume a different news window");
  if (commit && !gitId.test(commit)) throw new Error("Invalid feed-store commit");
  const previous = labels["source.as_of"];
  const digest = labels["source.urls_sha256"];
  let prior: FeedItem[] = [];
  if (previous || digest) {
    const then = new Date(previous);
    if (!Number.isFinite(then.getTime()) || then > now || !digest) {
      throw new Error("Invalid news checkpoint or clock moved backwards");
    }
    const priorVersion = savedUrlVersion(labels);
    prior = await readWindow(store, hours, then, priorVersion);
    const saved = labels["source.commit"];
    let matches = urlDigest(prior) === digest;
    if (!matches && saved) {
      prior = await archivedWindow(store, saved, hours, then, priorVersion);
      matches = urlDigest(prior) === digest;
    }
    if (!matches) {
      throw new Error("Cannot reconstruct the previous news window. Restore feed history before resuming.");
    }
  }

  const items = await readWindow(store, hours, now, version);
  if (!items.length) throw new Error(`Refusing to publish an empty ${label} news window`);
  const urls = new Set(items.map(({ url }) => url));
  return {
    expired: prior.map(({ url }) => url).filter((url) => !urls.has(url)),
    items,
    labels: {
      window: label,
      "source.as_of": now.toISOString(),
      "source.url_version": version,
      "source.urls_sha256": urlDigest(items),
      "source.commit": commit,
    },
  };
}

if (import.meta.main) {
  const { sha256, labels } = JSON.parse(await Bun.stdin.text());
  const tag = process.env.NEWS_WINDOW;
  if (!isWindowName(tag)) throw new Error(`Set NEWS_WINDOW to one of: ${Object.keys(windows).join(", ")}`);
  if (sha256 !== "0".repeat(64) && !labels["source.as_of"]) {
    throw new Error("Missing news checkpoint. Start from a fresh build.");
  }
  const now = process.env.NEWS_AS_OF ? new Date(process.env.NEWS_AS_OF) : new Date();
  const batch = await prepareWindow(tag, resolveStoreDir(), now, labels, process.env.NEWS_STORE_COMMIT);
  const emit = (op: unknown) => Bun.stdout.write(JSON.stringify(op) + "\n");

  // Keep skipped URLs in the source digest so corrections can be replayed.
  const metadata = metadataCounts();
  const documents = [];
  for (const item of batch.items) {
    try {
      documents.push(toDocument(item, metadata));
    } catch (error) {
      if (!(error instanceof MissingNewsMetadata)) throw error;
      console.warn(JSON.stringify({ tag, feedId: item.feedId, url: item.url, skipped: error.message }));
    }
  }
  const skipped = batch.items.length - documents.length;
  console.error(JSON.stringify({ tag, metadata, skipped }));
  if (!documents.length) throw new Error(`Refusing to publish ${tag} without any valid News documents`);

  // At any automatic checkpoint, the saved window must cover every live URL.
  // Finish deletions under the old label, then switch before the first insert.
  for (const url of batch.expired) await emit({ op: "delete", url });
  await emit({ op: "label", labels: batch.labels });
  for (const document of documents) await emit(document);
  console.error(JSON.stringify({ tag, asOf: now, deleted: batch.expired.length, items: documents.length, skipped }));
}
