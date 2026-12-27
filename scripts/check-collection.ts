#!/usr/bin/env bun
/**
 * Deterministic validator for Library collections (Corpusfile, emitted records
 * from INGEST or STREAM, and README.md discovery rules).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

export const MAX_META_CODE_POINTS = 255;

const DISCOVERY_EXEMPT = new Set(["_/index", "_/helloworld"]);

const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "gbraid",
  "wbraid",
  "msclkid",
  "mc_cid",
  "mc_eid",
  "igshid",
  "ref_src",
  "ref_url",
  "s_cid",
  "mkt_tok",
  "_hsenc",
  "_hsmi",
]);

const HTML_TAG_PATTERN = /<\/?(?:p|div|span|br|a|ul|ol|li|table|tr|td|th|h[1-6]|script|style|img|em|strong)(?=[\s/>])[^>]*>/i;
const HTML_ENTITY_PATTERN = /&(?:nbsp|amp|lt|gt|quot|#\d+|#x[0-9a-f]+);/i;
const WIKITEXT_PATTERN = /\[\[[^\]\n]{1,120}\]\]|\{\{[^}\n]{1,120}\}\}/;
const BARE_PLACEHOLDER_PATTERN = /^(?:n\/a|na|none|null|undefined|untitled|todo|tbd|placeholder|-+|\.+)$/i;
const BARE_ID_PATTERN = /^(?:[0-9a-f]{8}-[0-9a-f-]{27}|[0-9a-f]{32,64}|[A-Z]{0,4}[-_]?\d{4,})$/i;

export type IssueSeverity = "error" | "warning";

export type CheckIssue = {
  severity: IssueSeverity;
  scope: "corpusfile" | "records" | "readme" | "stream";
  message: string;
  location?: string;
};

export type ParsedCorpusfile = {
  directives: Set<string>;
  bodyStore?: boolean;
  metaStore?: boolean;
  labels: Record<string, string>;
  ingestPatterns: string[];
  streamCommand?: string;
  exampleJson?: Record<string, unknown>;
  exampleParseError?: string;
};

export type EmittedRecord = {
  op?: string;
  url?: unknown;
  meta?: unknown;
  body?: unknown;
  labels?: unknown;
};

export type RecordAuditSummary = {
  totalLines: number;
  documentCount: number;
  uniqueUrls: number;
  duplicateUrls: number;
  withBody: number;
  missingTitle: number;
  missingDescription: number;
  titleTooLong: number;
  descriptionTooLong: number;
  duplicateTitleDescription: number;
  markupInMeta: number;
  trackingUrls: number;
};

export type CollectionCheckResult = {
  collectionId: string;
  collectionDir: string;
  corpusfile?: ParsedCorpusfile;
  recordSummary?: RecordAuditSummary;
  issues: CheckIssue[];
};

export function codePointLength(value: string): number {
  return Array.from(value).length;
}

export function normalizeComparable(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2026.!?'"`()[\]{}:;,/\\|_–—-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function hasTrackingParams(rawUrl: string): string[] {
  try {
    const parsed = new URL(rawUrl);
    const found: string[] = [];
    for (const key of parsed.searchParams.keys()) {
      const lower = key.toLowerCase();
      if (lower.startsWith("utm_") || TRACKING_PARAMS.has(lower)) {
        found.push(key);
      }
    }
    return found;
  } catch {
    return [];
  }
}

function parseLabelTokens(text: string): Record<string, string> {
  const labels: Record<string, string> = {};
  const tokenRe = /([A-Za-z0-9_.-]+)=("((?:\\.|[^"\\])*)"|([^\s]+))/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(text)) !== null) {
    const key = match[1]!;
    const rawValue = match[3] !== undefined ? match[3].replace(/\\"/g, '"').replace(/\\\\/g, "\\") : match[4]!;
    labels[key] = rawValue;
  }
  return labels;
}

export function parseCorpusfile(content: string): ParsedCorpusfile {
  const directives = new Set<string>();
  const labels: Record<string, string> = {};
  const ingestPatterns: string[] = [];
  let bodyStore: boolean | undefined;
  let metaStore: boolean | undefined;
  let streamCommand: string | undefined;

  // Join backslash-continued directive lines while preserving comments for example extraction.
  const rawLines = content.split(/\r?\n/);
  const logicalLines: string[] = [];
  let buffer = "";
  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!buffer && (trimmed === "" || trimmed.startsWith("#"))) continue;
    if (trimmed.endsWith("\\")) {
      buffer += (buffer ? " " : "") + trimmed.slice(0, -1).trim();
    } else {
      logicalLines.push(buffer ? `${buffer} ${trimmed}` : trimmed);
      buffer = "";
    }
  }
  if (buffer) logicalLines.push(buffer);

  for (const line of logicalLines) {
    const firstSpace = line.search(/\s/);
    const verb = (firstSpace === -1 ? line : line.slice(0, firstSpace)).toUpperCase();
    const rest = firstSpace === -1 ? "" : line.slice(firstSpace + 1).trim();
    directives.add(verb);
    if (verb === "BODY") {
      const m = /store=(true|false)/i.exec(rest);
      if (m) bodyStore = m[1]!.toLowerCase() === "true";
    } else if (verb === "META") {
      const m = /store=(true|false)/i.exec(rest);
      if (m) metaStore = m[1]!.toLowerCase() === "true";
    } else if (verb === "LABEL") {
      Object.assign(labels, parseLabelTokens(rest));
    } else if (verb === "INGEST") {
      if (rest) ingestPatterns.push(rest);
    } else if (verb === "STREAM") {
      streamCommand = rest;
    }
  }

  // Extract commented `# Example document` JSON block if present.
  let exampleJson: Record<string, unknown> | undefined;
  let exampleParseError: string | undefined;
  for (let i = 0; i < rawLines.length; i++) {
    if (/^#\s*Example document\b/i.test(rawLines[i]!.trim())) {
      const jsonLines: string[] = [];
      let started = false;
      let depth = 0;
      for (let j = i + 1; j < rawLines.length; j++) {
        const line = rawLines[j]!.trim();
        if (!line.startsWith("#")) break;
        const body = line.replace(/^#\s?/, "");
        if (!started) {
          if (body.trim().startsWith("{")) started = true;
          else continue;
        }
        jsonLines.push(body);
        for (const ch of body) {
          if (ch === "{") depth++;
          else if (ch === "}") depth--;
        }
        if (started && depth <= 0) break;
      }
      if (jsonLines.length > 0) {
        try {
          const parsed = JSON.parse(jsonLines.join("\n"));
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            exampleJson = parsed as Record<string, unknown>;
          } else {
            exampleParseError = "Example document comment is not a JSON object";
          }
        } catch (error) {
          exampleParseError = `Invalid JSON in Example document comment: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
      break;
    }
  }

  return {
    directives,
    bodyStore,
    metaStore,
    labels,
    ingestPatterns,
    streamCommand,
    exampleJson,
    exampleParseError,
  };
}

export function checkCorpusfile(parsed: ParsedCorpusfile): CheckIssue[] {
  const issues: CheckIssue[] = [];
  if (!parsed.directives.has("INGEST") && !parsed.directives.has("STREAM")) {
    issues.push({
      severity: "error",
      scope: "corpusfile",
      message: "Corpusfile must declare at least one INGEST or STREAM directive.",
    });
  }
  if (!parsed.labels.name?.trim()) {
    issues.push({
      severity: "error",
      scope: "corpusfile",
      message: 'Corpusfile LABEL is missing a non-empty "name".',
    });
  }
  if (!parsed.labels.description?.trim()) {
    issues.push({
      severity: "error",
      scope: "corpusfile",
      message: 'Corpusfile LABEL is missing a non-empty "description".',
    });
  }
  if (parsed.exampleParseError) {
    issues.push({
      severity: "error",
      scope: "corpusfile",
      message: parsed.exampleParseError,
    });
  } else if (!parsed.exampleJson) {
    issues.push({
      severity: "warning",
      scope: "corpusfile",
      message: "Corpusfile is missing a commented `# Example document` JSON block.",
    });
  } else {
    if (typeof parsed.exampleJson.url !== "string" || !parsed.exampleJson.url.startsWith("http")) {
      issues.push({
        severity: "error",
        scope: "corpusfile",
        message: "Example document in Corpusfile must include a valid http(s) url.",
      });
    }
    const meta = parsed.exampleJson.meta as Record<string, unknown> | undefined;
    if (!meta || typeof meta !== "object" || typeof meta.title !== "string" || typeof meta.description !== "string") {
      issues.push({
        severity: "error",
        scope: "corpusfile",
        message: "Example document in Corpusfile must include meta.title and meta.description strings.",
      });
    }
  }
  return issues;
}

export function checkReadme(content: string, collectionId: string): CheckIssue[] {
  const issues: CheckIssue[] = [];
  const exempt = DISCOVERY_EXEMPT.has(collectionId);
  const lines = content.split(/\r?\n/);
  const firstNonEmpty = lines.find((line) => line.trim().length > 0)?.trim() ?? "";

  if (!firstNonEmpty.startsWith("# ")) {
    issues.push({
      severity: "error",
      scope: "readme",
      message: "README.md must start with a level-1 `# <Collection Name>` heading.",
    });
  }

  if (exempt) return issues;

  // 1. Disallow collection identifier (`org/name`) in prose outside source links
  const escapedId = collectionId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const idPattern = new RegExp(`(?<![A-Za-z0-9_./-])${escapedId}(?![A-Za-z0-9_.-])`);
  // 2. Disallow self-links to the collection directory itself (links to subfiles like feeds.yaml are allowed)
  const selfDirLink = new RegExp(`github\\.com/runcorpus/library/(?:tree|blob)/[^/]+/${escapedId}/?(?:[.\\)\\s"']|$)`, "i");
  const tableSeparator = /^\s*\|?\s*:?-{3,}:?\s*\|/;
  const forbiddenHeading = /^#{2,6}\s+(?:metadata|fields|schema|records|sample queries|example queries|cli|build|usage|installation)\b/i;
  const cliTutorial = /\b(?:corpus\s+(?:build|push|add|search)|bun\s+run\s+(?:build|push))\b/;
  const rawHash = /\b[a-f0-9]{64}\b/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const loc = `README.md:${i + 1}`;
    if (selfDirLink.test(line)) {
      issues.push({
        severity: "error",
        scope: "readme",
        location: loc,
        message: `README.md must omit links to its own repository directory (${collectionId}).`,
      });
    } else if (idPattern.test(line.replace(/https?:\/\/[^\s)]+/g, ""))) {
      issues.push({
        severity: "error",
        scope: "readme",
        location: loc,
        message: `README.md must omit the collection identifier "${collectionId}" from prose.`,
      });
    }
    if (tableSeparator.test(line)) {
      issues.push({
        severity: "error",
        scope: "readme",
        location: loc,
        message: "README.md must omit Markdown tables (describe coverage in plain prose).",
      });
    }
    if (forbiddenHeading.test(line.trim())) {
      issues.push({
        severity: "error",
        scope: "readme",
        location: loc,
        message: `README.md heading "${line.trim()}" violates discovery style (omit metadata/field/CLI/sample-query sections).`,
      });
    }
    if (cliTutorial.test(line)) {
      issues.push({
        severity: "error",
        scope: "readme",
        location: loc,
        message: "README.md must keep CLI build/push/search commands out of discovery prose.",
      });
    }
    if (rawHash.test(line)) {
      issues.push({
        severity: "warning",
        scope: "readme",
        location: loc,
        message: "README.md appears to contain a raw 64-hex snapshot hash.",
      });
    }
  }

  return issues;
}

export function auditRecords(
  records: Array<{ record: EmittedRecord; location: string }>,
  corpusfile?: ParsedCorpusfile,
): { summary: RecordAuditSummary; issues: CheckIssue[] } {
  const issues: CheckIssue[] = [];
  const seenUrls = new Map<string, string>();
  const observedMetaKeys = new Set<string>();
  let observedBody = false;

  const summary: RecordAuditSummary = {
    totalLines: records.length,
    documentCount: 0,
    uniqueUrls: 0,
    duplicateUrls: 0,
    withBody: 0,
    missingTitle: 0,
    missingDescription: 0,
    titleTooLong: 0,
    descriptionTooLong: 0,
    duplicateTitleDescription: 0,
    markupInMeta: 0,
    trackingUrls: 0,
  };

  for (const { record, location } of records) {
    // Skip control operations (`flush`, `label`, `delete`) that are not document ingestions.
    if (record.op && record.op !== "ingest") continue;
    if (!record.op && record.url === undefined && record.labels !== undefined) continue;

    summary.documentCount += 1;

    // 1. URL validation
    if (typeof record.url !== "string" || !record.url.trim()) {
      issues.push({ severity: "error", scope: "records", location, message: "Missing non-empty url string." });
    } else {
      const url = record.url;
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          issues.push({ severity: "error", scope: "records", location, message: `URL must use http(s): ${url}` });
        }
        if (parsed.username || parsed.password) {
          issues.push({ severity: "error", scope: "records", location, message: `URL must not contain credentials: ${url}` });
        }
      } catch {
        issues.push({ severity: "error", scope: "records", location, message: `Invalid URL: ${url}` });
      }
      if (seenUrls.has(url)) {
        summary.duplicateUrls += 1;
        issues.push({
          severity: "error",
          scope: "records",
          location,
          message: `Duplicate document URL "${url}" (first seen at ${seenUrls.get(url)}).`,
        });
      } else {
        seenUrls.set(url, location);
      }
      const tracking = hasTrackingParams(url);
      if (tracking.length > 0) {
        summary.trackingUrls += 1;
        issues.push({
          severity: "error",
          scope: "records",
          location,
          message: `URL contains unstripped tracking parameter(s) [${tracking.join(", ")}]: ${url}`,
        });
      }
    }

    // 2. Metadata validation
    const meta = record.meta;
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
      summary.missingTitle += 1;
      summary.missingDescription += 1;
      issues.push({ severity: "error", scope: "records", location, message: "Document must include a meta object." });
    } else {
      const metaObj = meta as Record<string, unknown>;
      for (const key of Object.keys(metaObj)) observedMetaKeys.add(key);

      const title = typeof metaObj.title === "string" ? metaObj.title.trim() : "";
      const description = typeof metaObj.description === "string" ? metaObj.description.trim() : "";

      if (!title) {
        summary.missingTitle += 1;
        issues.push({ severity: "error", scope: "records", location, message: "Missing or blank meta.title." });
      } else {
        if (codePointLength(title) > MAX_META_CODE_POINTS) {
          summary.titleTooLong += 1;
          issues.push({
            severity: "error",
            scope: "records",
            location,
            message: `meta.title exceeds ${MAX_META_CODE_POINTS} Unicode code points (${codePointLength(title)}).`,
          });
        }
        if (BARE_PLACEHOLDER_PATTERN.test(title) || BARE_ID_PATTERN.test(title)) {
          issues.push({
            severity: "error",
            scope: "records",
            location,
            message: `meta.title looks like a bare ID or placeholder: "${title}".`,
          });
        }
        if (HTML_TAG_PATTERN.test(title) || HTML_ENTITY_PATTERN.test(title) || WIKITEXT_PATTERN.test(title)) {
          summary.markupInMeta += 1;
          issues.push({
            severity: "error",
            scope: "records",
            location,
            message: `meta.title contains unstripped HTML/wikitext markup: "${title.slice(0, 80)}".`,
          });
        }
      }

      if (!description) {
        summary.missingDescription += 1;
        issues.push({ severity: "error", scope: "records", location, message: "Missing or blank meta.description." });
      } else {
        if (codePointLength(description) > MAX_META_CODE_POINTS) {
          summary.descriptionTooLong += 1;
          issues.push({
            severity: "error",
            scope: "records",
            location,
            message: `meta.description exceeds ${MAX_META_CODE_POINTS} Unicode code points (${codePointLength(description)}).`,
          });
        }
        if (BARE_PLACEHOLDER_PATTERN.test(description) || BARE_ID_PATTERN.test(description)) {
          issues.push({
            severity: "error",
            scope: "records",
            location,
            message: `meta.description looks like a bare ID or placeholder: "${description}".`,
          });
        }
        if (HTML_TAG_PATTERN.test(description) || HTML_ENTITY_PATTERN.test(description) || WIKITEXT_PATTERN.test(description)) {
          summary.markupInMeta += 1;
          issues.push({
            severity: "error",
            scope: "records",
            location,
            message: `meta.description contains unstripped HTML/wikitext markup: "${description.slice(0, 80)}".`,
          });
        }
      }

      if (title && description) {
        const normTitle = normalizeComparable(title);
        const normDesc = normalizeComparable(description);
        if (normTitle && normTitle === normDesc) {
          summary.duplicateTitleDescription += 1;
          issues.push({
            severity: "error",
            scope: "records",
            location,
            message: `meta.description repeats meta.title ("${title.slice(0, 80)}").`,
          });
        }
      }
    }

    // 3. Optional body validation
    if (record.body !== undefined) {
      observedBody = true;
      summary.withBody += 1;
      const body = record.body as Record<string, unknown>;
      if (
        !body ||
        typeof body !== "object" ||
        typeof body.filetype !== "string" ||
        typeof body.data_type !== "string" ||
        typeof body.data !== "string"
      ) {
        issues.push({
          severity: "error",
          scope: "records",
          location,
          message: "body must be { filetype: string, data_type: string, data: string }.",
        });
      }
    }
  }

  summary.uniqueUrls = seenUrls.size;

  // Cross-check Corpusfile example keys against actual emitted records when both exist.
  if (corpusfile?.exampleJson && summary.documentCount > 0) {
    const exampleMeta = corpusfile.exampleJson.meta;
    if (exampleMeta && typeof exampleMeta === "object" && !Array.isArray(exampleMeta)) {
      const exampleKeys = new Set(Object.keys(exampleMeta as Record<string, unknown>));
      const extraInRecords = [...observedMetaKeys].filter((k) => !exampleKeys.has(k));
      if (extraInRecords.length > 0) {
        issues.push({
          severity: "warning",
          scope: "corpusfile",
          message: `Emitted meta keys [${extraInRecords.sort().join(", ")}] are not shown in Corpusfile # Example document.`,
        });
      }
    }
    if (corpusfile.exampleJson.body !== undefined && !observedBody) {
      issues.push({
        severity: "warning",
        scope: "corpusfile",
        message: "Corpusfile # Example document shows a body, but no sampled record emitted a body.",
      });
    }
  }

  return { summary, issues };
}

export function parseNdjsonRecords(ndjson: string, sourceLabel: string): {
  records: Array<{ record: EmittedRecord; location: string }>;
  parseIssues: CheckIssue[];
} {
  const records: Array<{ record: EmittedRecord; location: string }> = [];
  const parseIssues: CheckIssue[] = [];
  const lines = ndjson.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) continue;
    const location = `${sourceLabel}:${i + 1}`;
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        parseIssues.push({
          severity: "error",
          scope: "records",
          location,
          message: "NDJSON line is not a JSON object (possible stdout pollution).",
        });
        continue;
      }
      records.push({ record: parsed as EmittedRecord, location });
    } catch (error) {
      parseIssues.push({
        severity: "error",
        scope: "records",
        location,
        message: `Invalid JSON on stdout (reserve stdout for NDJSON only): ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
  return { records, parseIssues };
}

function parseMarkdownFrontmatter(markdown: string): { frontmatter?: Record<string, unknown>; body: string; error?: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(markdown);
  if (!match) return { body: markdown, error: "Missing YAML frontmatter delimited by ---" };
  try {
    const parsed = Bun.YAML.parse(match[1]!);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { body: match[2]!, error: "YAML frontmatter must be a mapping" };
    }
    return { frontmatter: parsed as Record<string, unknown>, body: match[2]! };
  } catch (error) {
    return { body: match[2]!, error: `Invalid YAML frontmatter: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export function loadIngestRecords(collectionDir: string, patterns: string[]): {
  records: Array<{ record: EmittedRecord; location: string }>;
  parseIssues: CheckIssue[];
} {
  const records: Array<{ record: EmittedRecord; location: string }> = [];
  const parseIssues: CheckIssue[] = [];
  for (const pattern of patterns) {
    const glob = new Bun.Glob(pattern);
    const matches = [...glob.scanSync({ cwd: collectionDir })].sort();
    if (matches.length === 0) {
      parseIssues.push({
        severity: "error",
        scope: "corpusfile",
        message: `INGEST pattern "${pattern}" matched zero files.`,
      });
      continue;
    }
    for (const rel of matches) {
      const full = join(collectionDir, rel);
      const raw = readFileSync(full, "utf8");
      if (rel.endsWith(".md")) {
        const { frontmatter, body, error } = parseMarkdownFrontmatter(raw);
        if (error || !frontmatter) {
          parseIssues.push({ severity: "error", scope: "records", location: rel, message: error ?? "Missing frontmatter" });
          continue;
        }
        const { url, ...meta } = frontmatter;
        records.push({
          location: rel,
          record: {
            url,
            meta,
            ...(body.trim() ? { body: { filetype: "md", data_type: "text/markdown", data: body } } : {}),
          },
        });
      } else if (rel.endsWith(".jsonl") || rel.endsWith(".ndjson")) {
        const parsed = parseNdjsonRecords(raw, rel);
        records.push(...parsed.records);
        parseIssues.push(...parsed.parseIssues);
      }
    }
  }
  return { records, parseIssues };
}

const STDIN_RESUME_PATTERN = /\b(?:Bun\.stdin|process\.stdin|readFileSync\s*\(\s*0\b|\/dev\/stdin|stdin\.text)\b/;

export function checkStreamLayout(collectionDir: string, corpusfile: ParsedCorpusfile): CheckIssue[] {
  if (!corpusfile.streamCommand) return [];
  const issues: CheckIssue[] = [];

  const downloadFile = join(collectionDir, "download.ts");
  let hasDownloadScript = existsSync(downloadFile);
  let downloadLocation = "download.ts";
  const pkgPath = join(collectionDir, "package.json");
  if (!hasDownloadScript && existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, unknown> };
      if (pkg.scripts && typeof pkg.scripts.download === "string") {
        hasDownloadScript = true;
        downloadLocation = "package.json";
      }
    } catch {
      // Ignore malformed package.json here; handled by package tooling.
    }
  }
  if (hasDownloadScript) {
    issues.push({
      severity: "warning",
      scope: "stream",
      location: downloadLocation,
      message:
        "STREAM collection has a separate download script; prefer stream-through partition-by-partition ingestion inside stream.ts without pre-downloading the full dataset.",
    });
  }

  const commandTokens = corpusfile.streamCommand.split(/\s+/);
  const entryToken = commandTokens.find((t) => /\.(?:ts|mts|js|mjs)$/.test(t));
  const entryFile = entryToken && existsSync(join(collectionDir, entryToken))
    ? entryToken
    : existsSync(join(collectionDir, "stream.ts"))
      ? "stream.ts"
      : undefined;

  if (entryFile) {
    const tsFiles = readdirSync(collectionDir, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.(?:ts|mts|js|mjs)$/.test(e.name) && !e.name.includes(".test."))
      .map((e) => e.name);
    const readsStdin = tsFiles.some((name) => {
      try {
        return STDIN_RESUME_PATTERN.test(readFileSync(join(collectionDir, name), "utf8"));
      } catch {
        return false;
      }
    });
    if (!readsStdin) {
      issues.push({
        severity: "warning",
        scope: "stream",
        location: entryFile,
        message:
          "STREAM producer does not appear to read stdin resume context ({ sha256, labels }); STREAM collections should be resumable and incremental by default.",
      });
    }
  }

  return issues;
}

export function checkCollection(options: {
  collectionDir: string;
  collectionId?: string;
  recordsPath?: string;
  ndjsonText?: string;
}): CollectionCheckResult {
  const collectionDir = resolve(options.collectionDir);
  const collectionId =
    options.collectionId ?? `${basename(resolve(collectionDir, ".."))}/${basename(collectionDir)}`;
  const issues: CheckIssue[] = [];

  const corpusfilePath = join(collectionDir, "Corpusfile");
  let corpusfile: ParsedCorpusfile | undefined;
  if (!existsSync(corpusfilePath)) {
    issues.push({ severity: "error", scope: "corpusfile", message: "Missing Corpusfile." });
  } else {
    corpusfile = parseCorpusfile(readFileSync(corpusfilePath, "utf8"));
    issues.push(...checkCorpusfile(corpusfile));
    issues.push(...checkStreamLayout(collectionDir, corpusfile));
  }

  const readmePath = join(collectionDir, "README.md");
  if (!existsSync(readmePath)) {
    issues.push({ severity: "error", scope: "readme", message: "Missing README.md." });
  } else {
    issues.push(...checkReadme(readFileSync(readmePath, "utf8"), collectionId));
  }

  let recordSummary: RecordAuditSummary | undefined;
  if (options.ndjsonText !== undefined || options.recordsPath !== undefined) {
    const raw = options.ndjsonText ?? readFileSync(resolve(options.recordsPath!), "utf8");
    const label = options.recordsPath ? relative(collectionDir, resolve(options.recordsPath)) || options.recordsPath : "records.ndjson";
    const { records, parseIssues } = parseNdjsonRecords(raw, label);
    issues.push(...parseIssues);
    const audited = auditRecords(records, corpusfile);
    recordSummary = audited.summary;
    issues.push(...audited.issues);
  } else if (corpusfile && corpusfile.ingestPatterns.length > 0) {
    const { records, parseIssues } = loadIngestRecords(collectionDir, corpusfile.ingestPatterns);
    issues.push(...parseIssues);
    const audited = auditRecords(records, corpusfile);
    recordSummary = audited.summary;
    issues.push(...audited.issues);
  }

  return { collectionId, collectionDir, corpusfile, recordSummary, issues };
}

function discoverCollections(rootDir: string): string[] {
  const glob = new Bun.Glob("*/*/Corpusfile");
  return [...glob.scanSync({ cwd: rootDir })]
    .filter((rel) => !rel.startsWith("node_modules/") && !rel.startsWith("."))
    .map((rel) => resolve(rootDir, rel, ".."))
    .sort();
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    args: Bun.argv.slice(2),
    allowPositionals: true,
    options: {
      records: { type: "string" },
      all: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help || (!values.all && positionals.length === 0)) {
    console.log(
      "Usage: bun run check:collection <org/name> [--records <sample.ndjson>] [--json]\n" +
        "       bun run check:collection --all [--json]\n" +
        "Validates Corpusfile directives/example, README.md discovery rules, and INGEST or sampled STREAM records.",
    );
    return values.help ? 0 : 2;
  }

  const cwd = process.cwd();
  const targets = values.all
    ? discoverCollections(cwd)
    : positionals.map((arg) => {
        const candidate = resolve(cwd, arg);
        if (existsSync(candidate) && statSync(candidate).isDirectory()) return candidate;
        const underLibrary = resolve(cwd, "library", arg);
        if (existsSync(underLibrary) && statSync(underLibrary).isDirectory()) return underLibrary;
        return candidate;
      });

  const results = targets.map((dir) =>
    checkCollection({
      collectionDir: dir,
      recordsPath: values.records,
    }),
  );

  if (values.json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    for (const res of results) {
      const errors = res.issues.filter((i) => i.severity === "error");
      const warnings = res.issues.filter((i) => i.severity === "warning");
      const status = errors.length === 0 ? "PASS" : "FAIL";
      const rec = res.recordSummary
        ? ` (${res.recordSummary.documentCount} docs, ${res.recordSummary.uniqueUrls} unique URLs)`
        : "";
      console.log(`${status} ${res.collectionId}${rec} — ${errors.length} errors, ${warnings.length} warnings`);
      for (const issue of res.issues) {
        const loc = issue.location ? ` [${issue.location}]` : "";
        console.log(`  ${issue.severity.toUpperCase()} (${issue.scope})${loc}: ${issue.message}`);
      }
    }
  }

  const totalErrors = results.reduce(
    (sum, r) => sum + r.issues.filter((i) => i.severity === "error").length,
    0,
  );
  return totalErrors === 0 ? 0 : 1;
}

if (import.meta.main) process.exitCode = await main();
