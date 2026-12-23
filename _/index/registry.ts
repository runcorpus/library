const registry = "https://library.runcorpus.com/v1";
const helloWorldId = "_/helloworld";
const excluded = new Set(["_/index", helloWorldId]);
export const helloWorldUrl = `${registry}/${helloWorldId}`;
const segment = "[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?";
const resourceName = new RegExp(`^(?:_|${segment})/${segment}$`);

function validResource(value: string): boolean {
  return value.length <= 512 && resourceName.test(value);
}
const tagName = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function preview(value: unknown, id: string) {
  const text = typeof value === "string" ? value
    .replace(/!?\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/<\/?[a-z][^>]*>|[`*]/gi, "")
    .replace(/\s+/gu, " ").trim() : "";
  if (text.toLowerCase() === id) return "";
  if (!/[\p{L}\p{N}]/u.test(text) || /^(?:\d+|https?:\/\/\S+)$/i.test(text)) return "";
  if (/^(?:n\/?a|none|null|unknown|untitled|no (?:title|description)(?: available)?)$/i.test(text)) return "";
  if (text.length <= 255) return text;
  const chars = Array.from(text.slice(0, 512));
  if (chars.length <= 255) return text;
  const boundary = chars.lastIndexOf(" ", 254);
  return chars.slice(0, boundary > 0 ? boundary : 254).join("") + "…";
}

export async function loadCatalogBatch(after: string, limit: number) {
  if (after && !validResource(after)) throw new Error("Invalid catalog cursor");
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error("Invalid catalog batch size");
  }

  async function read(path: string, { allowMissing = false } = {}) {
    const response = await fetch(new URL(registry + path), {
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok && !(allowMissing && response.status === 404)) {
      throw new Error(`Library returned HTTP ${response.status} for ${path}`);
    }
    return response;
  }

  async function loadManifest(id: string, tag: string) {
    const pointer = record(await (await read(`/${id}/tags/${tag}`)).json());
    const digest = text(pointer?.digest);
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error(`Invalid V1 tag for ${id}:${tag}`);
    const response = await read(`/${id}/manifests/${digest}`);
    const bytes = await response.arrayBuffer();
    if (Bun.SHA256.hash(bytes, "hex") !== digest) throw new Error(`Manifest digest mismatch for ${id}`);
    const manifest = record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    if (manifest?.schema !== "https://runcorpus.com/v1/schema" || !record(manifest.roots)) {
      throw new Error(`Invalid V1 manifest for ${id}`);
    }
    return manifest;
  }

  async function list(
    path: string,
    field: "corpus" | "tags",
    key: (value: unknown) => unknown,
    valid: (value: string) => boolean,
    last = "",
    maxEntries = Infinity,
  ) {
    const entries: string[] = [];
    for (;;) {
      const query = new URLSearchParams({ n: String(Math.min(100, maxEntries - entries.length)) });
      if (last) query.set("last", last);
      const response = await read(`${path}?${query}`);
      const page = record(await response.json())?.[field];
      if (!Array.isArray(page)) throw new Error(`Invalid Library list at ${path}`);
      for (const item of page) {
        const value = key(item);
        if (typeof value !== "string" || !valid(value) || value <= last) {
          throw new Error(`Invalid or unordered Library list at ${path}`);
        }
        entries.push(value);
        last = value;
      }
      if (entries.length >= maxEntries || !response.headers.get("link")?.includes('rel="next"')) {
        return entries;
      }
      if (!page.length) throw new Error(`Library list at ${path} did not advance`);
    }
  }

  // Keep one eligible lookahead ID even if all excluded IDs are on this page.
  async function catalogIds(cursor: string) {
    const ids = await list("/", "corpus", (item) => record(item)?.id, validResource, cursor, limit + excluded.size + 1);
    return ids.filter((id) => !excluded.has(id));
  }

  let ids = await catalogIds(after);
  // The tail of the catalog may have disappeared since the previous run.
  if (after && !ids.length) ids = await catalogIds("");
  const selected = ids.slice(0, limit);
  const nextCursor = ids.length > selected.length ? selected.at(-1)! : "";
  const documents = [];
  const counts = {
    title: { native: 0, derived: 0, missing: 0 },
    description: { native: 0, derived: 0, missing: 0 },
  };
  for (const id of selected) {
    const tags = await list(`/${id}/tags`, "tags", (tag) => tag, (tag) => tagName.test(tag));
    const tag = tags.includes("latest") ? "latest" : tags.length === 1 ? tags[0] : undefined;
    if (!tag) throw new Error(`No unambiguous default snapshot for ${id}`);

    const [metadata, manifest, readme] = await Promise.all([
      read(`/${id}`).then(async (response) => record(await response.json())),
      loadManifest(id, tag),
      read(`/${id}/readme`, { allowMissing: true }).then((response) =>
        response.ok ? response.text() : "",
      ),
    ]);
    if (!metadata) throw new Error(`Invalid Library metadata for ${id}`);
    const labels = record(manifest.labels);
    const nativeTitle = preview(labels?.name, id) || preview(metadata.name, id);
    const title = nativeTitle || preview(readme.match(/^#\s+(.+)$/m)?.[1], id);
    const distinct = (value: unknown) => {
      const candidate = preview(value, id);
      return candidate.toLowerCase() === title.toLowerCase() ? "" : candidate;
    };
    const nativeDescription = distinct(metadata.description) || distinct(labels?.description);
    const description = nativeDescription || readme
      .replace(/^# +.+$/gm, "")
      .split(/\r?\n\s*\r?\n/)
      .filter(block => /^[\p{L}\p{N}*\[]/u.test(block.trim()))
      .map(distinct).find(Boolean);
    counts.title[!title ? "missing" : nativeTitle ? "native" : "derived"]++;
    counts.description[!description ? "missing" : nativeDescription ? "native" : "derived"]++;
    if (!title || !description) {
      console.error(JSON.stringify({ metadata: counts }));
      throw new Error("Missing catalog metadata for " + id + " after checking registry, labels and README");
    }
    const region = text(labels?.region);
    const language = text(labels?.language);
    documents.push({
      url: `${registry}/${id}`,
      meta: {
        title,
        description,
        corpus: id,
        ...(region && { region }),
        ...(language && { language }),
      },
      ...(readme.trim() && { body: { filetype: "md", data_type: "text/markdown", data: readme } }),
    });
  }
  if (!documents.length) throw new Error("The Library catalog contains no routing targets");
  return { documents, nextCursor, counts };
}
