#!/usr/bin/env bun
/**
 * Deterministic validator for Library collections (Corpusfile, emitted records
 * from INGEST or STREAM, and README.md discovery rules).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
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
  lexical?: string;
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
  let lexical: string | undefined;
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
    } else if (verb === "LEXICAL") {
      if (rest) lexical = rest;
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
    lexical,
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
const FLUSH_OP_PATTERN = /["']op["']\s*:\s*["']flush["']|\bop\s*:\s*["']flush["']/;
const SQLITE_PATTERN = /["'](?:bun:sqlite|better-sqlite3|sqlite3)["']/;
const RELATIVE_IMPORT_PATTERN =
  /(?:import|export)\s+(?:[^"'`]*?\s+from\s+)?["'](\.\.?\/[^"']+)["']|import\(\s*["'](\.\.?\/[^"']+)["']\s*\)/g;
const MAX_IMPORT_DEPTH = 4;

export type StreamInspection = {
  entryFile?: string;
  hasDownloadScript: boolean;
  downloadLocation?: string;
  readsStdin: boolean;
  emitsFlush: boolean;
  usesSqlite: boolean;
  scannedFiles: string[];
};

function findRepoRoot(startDir: string): string {
  let current = resolve(startDir);
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(current, ".git"))) return current;
    const pkgPath = join(current, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { workspaces?: unknown };
        if (pkg.workspaces) return current;
      } catch {
        // Ignore malformed package.json while walking up.
      }
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  // Fallback for synthetic temp fixtures: allow sibling directories under <org>/ and workspace root.
  return resolve(startDir, "..", "..");
}

function isWithinDir(candidate: string, root: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith("/"));
}

function resolveRelativeModule(fromFile: string, specifier: string): string | undefined {
  const base = resolve(dirname(fromFile), specifier);
  const candidates: string[] = [base];
  if (/\.(?:js|mjs)$/.test(base)) {
    const stem = base.replace(/\.(?:js|mjs)$/, "");
    candidates.push(`${stem}.ts`, `${stem}.mts`);
  }
  candidates.push(`${base}.ts`, `${base}.mts`, `${base}.js`, `${base}.mjs`);
  candidates.push(join(base, "index.ts"), join(base, "index.mts"), join(base, "index.js"), join(base, "index.mjs"));

  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch {
      // Ignore unreadable candidates.
    }
  }
  return undefined;
}

export function collectStreamSourceFiles(collectionDir: string, entryFile?: string): string[] {
  const absCollection = resolve(collectionDir);
  const repoRoot = findRepoRoot(absCollection);
  const visited = new Set<string>();
  const queue: Array<{ file: string; depth: number }> = [];

  const enqueue = (file: string, depth: number) => {
    const abs = resolve(file);
    if (visited.has(abs) || depth > MAX_IMPORT_DEPTH) return;
    if (!isWithinDir(abs, repoRoot)) return;
    if (abs.split("/").includes("node_modules")) return;
    visited.add(abs);
    queue.push({ file: abs, depth });
  };

  if (entryFile) {
    const entryPath = resolve(absCollection, entryFile);
    if (existsSync(entryPath) && statSync(entryPath).isFile()) enqueue(entryPath, 0);
  }
  try {
    for (const entry of readdirSync(absCollection, { withFileTypes: true })) {
      if (entry.isFile() && /\.(?:ts|mts|js|mjs)$/.test(entry.name) && !entry.name.includes(".test.")) {
        enqueue(join(absCollection, entry.name), 0);
      }
    }
  } catch {
    // Ignore unreadable collection directory.
  }

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.depth >= MAX_IMPORT_DEPTH) continue;
    let source = "";
    try {
      source = readFileSync(current.file, "utf8");
    } catch {
      continue;
    }
    RELATIVE_IMPORT_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = RELATIVE_IMPORT_PATTERN.exec(source)) !== null) {
      const specifier = match[1] ?? match[2];
      if (!specifier) continue;
      const resolved = resolveRelativeModule(current.file, specifier);
      if (resolved) enqueue(resolved, current.depth + 1);
    }
  }

  return [...visited].sort();
}

export function inspectStreamLayout(collectionDir: string, corpusfile: ParsedCorpusfile): StreamInspection {
  const downloadFile = join(collectionDir, "download.ts");
  let hasDownloadScript = existsSync(downloadFile);
  let downloadLocation: string | undefined = hasDownloadScript ? "download.ts" : undefined;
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

  const commandTokens = (corpusfile.streamCommand ?? "").split(/\s+/).filter(Boolean);
  const entryToken = commandTokens.find((t) => /\.(?:ts|mts|js|mjs)$/.test(t));
  const entryFile = entryToken && existsSync(join(collectionDir, entryToken))
    ? entryToken
    : existsSync(join(collectionDir, "stream.ts"))
      ? "stream.ts"
      : undefined;

  const scannedFiles = entryFile ? collectStreamSourceFiles(collectionDir, entryFile) : [];
  let readsStdin = false;
  let emitsFlush = false;
  let usesSqlite = false;

  for (const file of scannedFiles) {
    try {
      const text = readFileSync(file, "utf8");
      if (STDIN_RESUME_PATTERN.test(text)) readsStdin = true;
      if (FLUSH_OP_PATTERN.test(text)) emitsFlush = true;
      if (SQLITE_PATTERN.test(text)) usesSqlite = true;
    } catch {
      // Ignore unreadable source files.
    }
  }

  return {
    entryFile,
    hasDownloadScript,
    downloadLocation,
    readsStdin,
    emitsFlush,
    usesSqlite,
    scannedFiles,
  };
}

export function checkStreamLayout(collectionDir: string, corpusfile: ParsedCorpusfile): CheckIssue[] {
  if (!corpusfile.streamCommand) return [];
  const issues: CheckIssue[] = [];
  const info = inspectStreamLayout(collectionDir, corpusfile);

  if (info.hasDownloadScript) {
    issues.push({
      severity: "warning",
      scope: "stream",
      location: info.downloadLocation,
      message:
        "STREAM collection has a separate download script; prefer stream-through partition-by-partition ingestion inside stream.ts without pre-downloading the full dataset.",
    });
  }

  if (info.entryFile && !info.readsStdin) {
    issues.push({
      severity: "warning",
      scope: "stream",
      location: info.entryFile,
      message:
        "STREAM producer does not appear to read stdin resume context ({ sha256, labels }); STREAM collections should be resumable and incremental by default.",
    });
  }

  return issues;
}

export type EvalSuiteInfo = {
  dirName: string;
  name: string;
  caseCount: number;
  latestRun?: {
    runId: string;
    accuracy?: number;
    passed?: number;
    total?: number;
    errors?: number;
  };
};

export type WorkflowInfo = {
  file: string;
  crons: string[];
  mentionsResumeOrPush: boolean;
};

export type LiveSnapshotInfo = {
  status: "found" | "not_built_locally" | "daemon_unavailable" | "skipped";
  ref: string;
  sha256?: string;
  residency?: string;
  totalBytes?: number;
  localBytes?: number;
  registry?: string | null;
  updatedAt?: number;
  sourceLabels: Record<string, string>;
};

export type CardSampleRecord = {
  url: string;
  title?: string;
  description?: string;
  source: "live_scan" | "records_file" | "ingest" | "corpusfile_example";
};

export type CorpusCard = {
  collectionId: string;
  collectionDir: string;
  tagRef: string;
  displayName: string;
  verdict: "READY" | "READY (with warnings)" | "BLOCKED";
  check: CollectionCheckResult;
  readmeOpening: string[];
  stream?: StreamInspection;
  workflows: WorkflowInfo[];
  scripts: string[];
  evals: EvalSuiteInfo[];
  hygieneFlags: string[];
  snapshot: LiveSnapshotInfo;
  samples: CardSampleRecord[];
};

function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return "unknown";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = "B";
  for (const nextUnit of units) {
    value /= 1024;
    unit = nextUnit;
    if (value < 1024) break;
  }
  return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${unit}`;
}

function truncateText(value: string, maxLen: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function extractReadmeOpening(collectionDir: string): string[] {
  const readmePath = join(collectionDir, "README.md");
  if (!existsSync(readmePath)) return [];
  const raw = readFileSync(readmePath, "utf8");
  const lines: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (lines.length > 0) break;
      continue;
    }
    if (trimmed.startsWith("#")) continue;
    lines.push(trimmed);
    if (lines.length >= 2) break;
  }
  return lines;
}

function readPackageScripts(collectionDir: string): string[] {
  const pkgPath = join(collectionDir, "package.json");
  if (!existsSync(pkgPath)) return [];
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, unknown> };
    if (!pkg.scripts || typeof pkg.scripts !== "object") return [];
    return Object.keys(pkg.scripts);
  } catch {
    return [];
  }
}

function discoverEvals(collectionDir: string): EvalSuiteInfo[] {
  const evalsDir = join(collectionDir, "evals");
  if (!existsSync(evalsDir)) return [];
  const suites: EvalSuiteInfo[] = [];
  let entries;
  try {
    entries = readdirSync(evalsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const suitePath = join(evalsDir, entry.name, "suite.yaml");
    if (!existsSync(suitePath)) continue;
    try {
      const yaml = readFileSync(suitePath, "utf8");
      const nameMatch = /^name:\s*(.+)$/m.exec(yaml);
      const name = nameMatch ? nameMatch[1]!.trim().replace(/^["']|["']$/g, "") : entry.name;
      const caseCount = (yaml.match(/^\s*-\s+question:/gm) ?? []).length;

      let latestRun: EvalSuiteInfo["latestRun"];
      const runsDir = join(evalsDir, entry.name, ".evals", "runs");
      if (existsSync(runsDir)) {
        const runDirs = readdirSync(runsDir, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name)
          .sort()
          .reverse();
        for (const runId of runDirs) {
          const summaryPath = join(runsDir, runId, "evals-summary.json");
          if (!existsSync(summaryPath)) continue;
          try {
            const summary = JSON.parse(readFileSync(summaryPath, "utf8")) as Record<string, unknown>;
            const stats = (summary.summary && typeof summary.summary === "object"
              ? summary.summary
              : summary) as Record<string, unknown>;
            const accuracy = typeof stats.accuracy === "number"
              ? stats.accuracy
              : typeof stats.score === "number"
                ? stats.score
                : undefined;
            const passed = typeof stats.passed === "number"
              ? stats.passed
              : typeof stats.correct === "number"
                ? stats.correct
                : undefined;
            const total = typeof stats.total === "number"
              ? stats.total
              : typeof stats.cases === "number"
                ? stats.cases
                : undefined;
            const errors = typeof stats.errors === "number" ? stats.errors : undefined;
            latestRun = { runId, accuracy, passed, total, errors };
            break;
          } catch {
            // Skip malformed summary files.
          }
        }
      }

      suites.push({ dirName: entry.name, name, caseCount, latestRun });
    } catch {
      // Ignore unreadable suite files.
    }
  }
  return suites.sort((a, b) => a.dirName.localeCompare(b.dirName));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function discoverWorkflows(collectionDir: string, collectionId: string): WorkflowInfo[] {
  const repoRoot = findRepoRoot(collectionDir);
  const workflowsDir = join(repoRoot, ".github", "workflows");
  if (!existsSync(workflowsDir)) return [];

  const [org = "", name = ""] = collectionId.split("/");
  const underscored = `${org}_${name}`;
  const dashed = `${org}-${name}`;
  const nameWordRe = name ? new RegExp(`\\b${escapeRegExp(name)}\\b`) : undefined;
  const orgPrefixRe = org && org !== "_" ? new RegExp(`\\b${escapeRegExp(org)}/`) : undefined;

  const matched: WorkflowInfo[] = [];
  let entries;
  try {
    entries = readdirSync(workflowsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const entry of entries) {
    if (!entry.isFile() || !/\.ya?ml$/i.test(entry.name)) continue;
    const fullPath = join(workflowsDir, entry.name);
    let content = "";
    try {
      content = readFileSync(fullPath, "utf8");
    } catch {
      continue;
    }

    const stem = entry.name.replace(/\.ya?ml$/i, "");
    const directMatch =
      content.includes(collectionId) ||
      stem === underscored ||
      stem === dashed ||
      (org === "_" && stem === name);
    const groupedMatch =
      !directMatch &&
      orgPrefixRe !== undefined &&
      nameWordRe !== undefined &&
      orgPrefixRe.test(content) &&
      nameWordRe.test(content);

    if (!directMatch && !groupedMatch) continue;

    const crons: string[] = [];
    const cronRe = /cron:\s*["']?([^"'\n#]+)["']?/g;
    let m: RegExpExecArray | null;
    while ((m = cronRe.exec(content)) !== null) {
      const expr = m[1]!.trim();
      if (expr && !crons.includes(expr)) crons.push(expr);
    }

    const mentionsResumeOrPush = /\b(?:push|resume|reconcile|refresh)\b/i.test(content);
    matched.push({ file: `.github/workflows/${entry.name}`, crons, mentionsResumeOrPush });
  }

  return matched.sort((a, b) => a.file.localeCompare(b.file));
}

const HYGIENE_ARTIFACT_EXT_RE = /\.(?:sqlite|sqlite3|db|zip|gz|tar|tgz|tmp|cache)$/i;
const HYGIENE_PILOT_RE = /^(?:Pilot\.Corpusfile|pilot[^/]*\.(?:ts|mts|js|mjs))$/;
const HYGIENE_SKIP_DIRS = new Set(["node_modules", ".git", ".evals"]);

export function checkHygiene(collectionDir: string): string[] {
  const absDir = resolve(collectionDir);
  const flags: string[] = [];

  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (HYGIENE_SKIP_DIRS.has(entry.name)) continue;
        walk(join(dir, entry.name), depth + 1);
      } else if (entry.isFile()) {
        const rel = relative(absDir, join(dir, entry.name));
        if (HYGIENE_PILOT_RE.test(entry.name)) {
          flags.push(`Leftover pilot file: ${rel}`);
        } else if (HYGIENE_ARTIFACT_EXT_RE.test(entry.name)) {
          flags.push(`Leftover build/cache artifact: ${rel}`);
        }
      }
    }
  };

  walk(absDir, 0);
  return flags.sort();
}

function inspectLiveSnapshot(tagRef: string): { snapshot: LiveSnapshotInfo; samples: CardSampleRecord[] } {
  const emptyNotFound: LiveSnapshotInfo = { status: "not_built_locally", ref: tagRef, sourceLabels: {} };
  const isSha = /^[0-9a-f]{64}$/i.test(tagRef);

  type ListItem = {
    ref?: string;
    tag?: string;
    sha256?: string;
    residency?: string;
    total_bytes?: number;
    local_bytes?: number;
    registry?: string | null;
    updated_at?: number;
    labels?: Record<string, string>;
  };

  let matched: ListItem | undefined;
  let after: string | undefined;
  for (let page = 0; page < 5; page++) {
    const args = ["corpus", "list", "--json", "--limit", "200"];
    if (isSha) args.push("--all");
    if (after) args.push("--after", after);
    let proc;
    try {
      proc = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe", timeout: 5000 });
    } catch {
      return { snapshot: { status: "daemon_unavailable", ref: tagRef, sourceLabels: {} }, samples: [] };
    }
    if (proc.exitCode !== 0) {
      return { snapshot: { status: "daemon_unavailable", ref: tagRef, sourceLabels: {} }, samples: [] };
    }
    try {
      const payload = JSON.parse(proc.stdout.toString()) as { items?: ListItem[]; next?: string; done?: boolean };
      const items = payload.items ?? [];
      matched = items.find((it) => it.ref === tagRef || it.tag === tagRef || it.sha256 === tagRef);
      if (matched || !payload.next || items.length === 0) break;
      after = payload.next;
    } catch {
      return { snapshot: { status: "daemon_unavailable", ref: tagRef, sourceLabels: {} }, samples: [] };
    }
  }

  if (!matched) {
    return { snapshot: emptyNotFound, samples: [] };
  }

  const sourceLabels: Record<string, string> = {};
  for (const [key, value] of Object.entries(matched.labels ?? {})) {
    if (key.startsWith("source.")) sourceLabels[key] = String(value);
  }

  const snapshot: LiveSnapshotInfo = {
    status: "found",
    ref: matched.ref ?? tagRef,
    sha256: matched.sha256,
    residency: matched.residency,
    totalBytes: matched.total_bytes,
    localBytes: matched.local_bytes,
    registry: matched.registry,
    updatedAt: matched.updated_at,
    sourceLabels,
  };

  const samples: CardSampleRecord[] = [];
  try {
    const scanProc = Bun.spawnSync(["corpus", "scan", "--meta", "--limit", "3", "--json", snapshot.ref], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: 10000,
    });
    if (scanProc.exitCode === 0) {
      const scanPayload = JSON.parse(scanProc.stdout.toString()) as {
        items?: Array<{ url?: string; meta?: Record<string, unknown> }>;
      };
      for (const item of (scanPayload.items ?? []).slice(0, 3)) {
        if (!item.url) continue;
        samples.push({
          url: item.url,
          title: typeof item.meta?.title === "string" ? item.meta.title : undefined,
          description: typeof item.meta?.description === "string" ? item.meta.description : undefined,
          source: "live_scan",
        });
      }
    }
  } catch {
    // Best-effort scan; leave samples empty for fallback.
  }

  return { snapshot, samples };
}

function extractFallbackSamples(options: {
  collectionDir: string;
  corpusfile?: ParsedCorpusfile;
  recordsPath?: string;
  ndjsonText?: string;
}): CardSampleRecord[] {
  const fromRecords = (
    records: Array<{ record: EmittedRecord }>,
    source: CardSampleRecord["source"],
  ): CardSampleRecord[] => {
    const out: CardSampleRecord[] = [];
    for (const { record } of records) {
      if (record.op === "delete" || record.op === "label" || record.op === "flush") continue;
      if (typeof record.url !== "string" || !record.url.trim()) continue;
      const meta =
        record.meta && typeof record.meta === "object" && !Array.isArray(record.meta)
          ? (record.meta as Record<string, unknown>)
          : undefined;
      out.push({
        url: record.url,
        title: typeof meta?.title === "string" ? meta.title : undefined,
        description: typeof meta?.description === "string" ? meta.description : undefined,
        source,
      });
      if (out.length >= 3) break;
    }
    return out;
  };

  if (options.ndjsonText !== undefined || options.recordsPath !== undefined) {
    const raw = options.ndjsonText ?? readFileSync(resolve(options.recordsPath!), "utf8");
    const parsed = parseNdjsonRecords(raw, options.recordsPath ?? "records.ndjson");
    const samples = fromRecords(parsed.records, "records_file");
    if (samples.length > 0) return samples;
  }

  if (options.corpusfile && options.corpusfile.ingestPatterns.length > 0) {
    const loaded = loadIngestRecords(options.collectionDir, options.corpusfile.ingestPatterns);
    const samples = fromRecords(loaded.records, "ingest");
    if (samples.length > 0) return samples;
  }

  const ex = options.corpusfile?.exampleJson;
  if (ex && typeof ex.url === "string") {
    const meta =
      ex.meta && typeof ex.meta === "object" && !Array.isArray(ex.meta)
        ? (ex.meta as Record<string, unknown>)
        : undefined;
    return [
      {
        url: ex.url,
        title: typeof meta?.title === "string" ? meta.title : undefined,
        description: typeof meta?.description === "string" ? meta.description : undefined,
        source: "corpusfile_example",
      },
    ];
  }

  return [];
}

export function generateCorpusCard(options: {
  collectionDir: string;
  collectionId?: string;
  tag?: string;
  recordsPath?: string;
  ndjsonText?: string;
  skipLiveCli?: boolean;
}): CorpusCard {
  const check = checkCollection(options);
  const tagRef = options.tag ?? `${check.collectionId}:latest`;
  const displayName = check.corpusfile?.labels.name?.trim() || check.collectionId;
  const stream = check.corpusfile?.streamCommand
    ? inspectStreamLayout(check.collectionDir, check.corpusfile)
    : undefined;
  const readmeOpening = extractReadmeOpening(check.collectionDir);
  const scripts = readPackageScripts(check.collectionDir);
  const evals = discoverEvals(check.collectionDir);
  const workflows = discoverWorkflows(check.collectionDir, check.collectionId);
  const hygieneFlags = checkHygiene(check.collectionDir);

  let snapshot: LiveSnapshotInfo = { status: "skipped", ref: tagRef, sourceLabels: {} };
  let samples: CardSampleRecord[] = [];
  if (!options.skipLiveCli) {
    const live = inspectLiveSnapshot(tagRef);
    snapshot = live.snapshot;
    samples = live.samples;
  }
  if (samples.length === 0) {
    samples = extractFallbackSamples({
      collectionDir: check.collectionDir,
      corpusfile: check.corpusfile,
      recordsPath: options.recordsPath,
      ndjsonText: options.ndjsonText,
    });
  }

  const errorCount = check.issues.filter((i) => i.severity === "error").length;
  const warningCount = check.issues.filter((i) => i.severity === "warning").length;
  const verdict: CorpusCard["verdict"] =
    errorCount > 0 ? "BLOCKED" : warningCount > 0 || hygieneFlags.length > 0 ? "READY (with warnings)" : "READY";

  return {
    collectionId: check.collectionId,
    collectionDir: check.collectionDir,
    tagRef,
    displayName,
    verdict,
    check,
    readmeOpening,
    stream,
    workflows,
    scripts,
    evals,
    hygieneFlags,
    snapshot,
    samples,
  };
}

export function formatCorpusCard(card: CorpusCard): string {
  const lines: string[] = [];
  const errors = card.check.issues.filter((i) => i.severity === "error");
  const warnings = card.check.issues.filter((i) => i.severity === "warning");
  const cf = card.check.corpusfile;

  lines.push(`## Corpus Card — ${card.displayName} (\`${card.tagRef}\`)`);
  lines.push(
    `**Verdict:** ${card.verdict} (${errors.length} errors, ${warnings.length} warnings, ${card.hygieneFlags.length} hygiene flags)`,
  );
  lines.push("");

  // 1. Identity & Discovery
  lines.push("### 1. Identity & Discovery");
  lines.push(`- **Name:** ${cf?.labels.name ?? "_(missing)_"}`);
  lines.push(`- **Description:** ${cf?.labels.description ?? "_(missing)_"}`);
  const extraLabels = ["region", "language", "attribution", "website"]
    .filter((k) => cf?.labels[k])
    .map((k) => `${k}=\`${cf!.labels[k]}\``);
  if (extraLabels.length > 0) lines.push(`- **Discovery labels:** ${extraLabels.join(" · ")}`);
  const storageParts = [
    `META store=${cf?.metaStore ?? "default(true)"}`,
    `BODY store=${cf?.bodyStore ?? "default(false)"}`,
    ...(cf?.lexical ? [`LEXICAL ${cf.lexical}`] : []),
  ];
  lines.push(`- **Storage & index:** ${storageParts.join(" · ")}`);
  if (card.readmeOpening.length > 0) {
    lines.push(`- **README opening:** ${truncateText(card.readmeOpening.join(" "), 280)}`);
  } else {
    lines.push("- **README opening:** _(missing or empty)_");
  }
  lines.push(
    `- **check:collection:** ${errors.length === 0 ? "PASS" : "FAIL"} (${errors.length} errors, ${warnings.length} warnings)`,
  );
  for (const issue of card.check.issues) {
    const loc = issue.location ? ` [${issue.location}]` : "";
    lines.push(`  - ${issue.severity.toUpperCase()} (${issue.scope})${loc}: ${issue.message}`);
  }
  lines.push("");

  // 2. Scale & Snapshot
  lines.push("### 2. Scale & Snapshot");
  if (card.snapshot.status === "found") {
    const shortSha = card.snapshot.sha256 ? card.snapshot.sha256.slice(0, 12) : "unknown";
    const residency = card.snapshot.residency ?? "unknown";
    lines.push(
      `- **Local snapshot:** \`${card.snapshot.ref}\` · sha256 \`${shortSha}…\` · residency \`${residency}\``,
    );
    lines.push(
      `- **Size:** total ${formatBytes(card.snapshot.totalBytes)} · local ${formatBytes(card.snapshot.localBytes)}`,
    );
    const sourceEntries = Object.entries(card.snapshot.sourceLabels);
    if (sourceEntries.length > 0) {
      lines.push(
        `- **Manifest source labels:** ${sourceEntries.map(([k, v]) => `\`${k}=${v}\``).join(" · ")}`,
      );
    } else {
      lines.push("- **Manifest source labels:** _(none)_");
    }
  } else if (card.snapshot.status === "not_built_locally") {
    lines.push(`- **Local snapshot:** Not found in local daemon for \`${card.tagRef}\` (run build or pass \`--tag <ref>\`).`);
  } else if (card.snapshot.status === "daemon_unavailable") {
    lines.push(`- **Local snapshot:** Offline (local \`corpus\` daemon unavailable).`);
  } else {
    lines.push(`- **Local snapshot:** Skipped live CLI lookup.`);
  }
  if (card.check.recordSummary) {
    const rs = card.check.recordSummary;
    lines.push(
      `- **Audited records:** ${rs.documentCount} docs (${rs.uniqueUrls} unique URLs, ${rs.withBody} with body)`,
    );
  }
  lines.push("- **Scope check (reviewer/agent):** Confirm full vs. partial snapshot, source release/date, and excluded records.");
  lines.push("");

  // 3. Streaming, Partitioning & Incremental Refresh
  lines.push("### 3. Streaming, Partitioning & Incremental Refresh");
  if (cf?.streamCommand && card.stream) {
    lines.push(`- **Mode:** \`STREAM ${cf.streamCommand}\``);
    const stagingNotes: string[] = [];
    if (card.stream.hasDownloadScript) stagingNotes.push(`separate download script (${card.stream.downloadLocation})`);
    if (card.stream.usesSqlite) stagingNotes.push("SQLite staging detected");
    lines.push(
      `- **Stream-through:** ${stagingNotes.length === 0 ? "Yes (no separate download script or SQLite staging)" : `No — ${stagingNotes.join("; ")}`}`,
    );
    lines.push(
      `- **Resumable (stdin context):** ${card.stream.readsStdin ? "Yes" : "No"} (scanned ${card.stream.scannedFiles.length} local/imported TS/JS files)`,
    );
    lines.push(`- **Partition checkpoints (\`op:"flush"\`):** ${card.stream.emitsFlush ? "Yes" : "No (final seal only)"}`);
  } else if (cf && cf.ingestPatterns.length > 0) {
    lines.push(`- **Mode:** \`INGEST ${cf.ingestPatterns.join(", ")}\` (static files)`);
  } else {
    lines.push("- **Mode:** _(none declared)_");
  }
  if (card.workflows.length > 0) {
    for (const wf of card.workflows) {
      const schedule = wf.crons.length > 0 ? `cron \`${wf.crons.join("`, `")}\`` : "manual / no cron";
      lines.push(`- **Workflow:** \`${wf.file}\` (${schedule})`);
    }
  } else {
    lines.push("- **Workflow:** None discovered under `.github/workflows/`.");
  }
  lines.push("");

  // 4. Sample Records
  lines.push("### 4. Sample Records");
  if (card.samples.length > 0) {
    const originLabel: Record<CardSampleRecord["source"], string> = {
      live_scan: "live `corpus scan`",
      records_file: "sampled `--records` NDJSON",
      ingest: "local `INGEST` files",
      corpusfile_example: "`Corpusfile` example (fallback; scan a local snapshot or pass `--records <sample.ndjson>` for live records)",
    };
    lines.push(`- **Source:** ${originLabel[card.samples[0]!.source]}`);
    for (const sample of card.samples) {
      const title = sample.title ? truncateText(sample.title, 90) : "_(no title)_";
      const desc = sample.description ? truncateText(sample.description, 140) : "_(no description)_";
      lines.push(`  - \`${sample.url}\` — **${title}** — ${desc}`);
    }
  } else {
    lines.push("- _(No sample records available; pass `--records <sample.ndjson>` or build locally.)_");
  }
  lines.push("");

  // 5. Verification & Evals
  lines.push("### 5. Verification & Evals");
  lines.push(
    `- **Package scripts:** ${card.scripts.length > 0 ? card.scripts.map((s) => `\`${s}\``).join(", ") : "_(no package.json scripts)_"}`,
  );
  if (card.evals.length > 0) {
    for (const suite of card.evals) {
      let runNote = "no saved run";
      if (suite.latestRun) {
        const parts: string[] = [`run \`${suite.latestRun.runId}\``];
        if (suite.latestRun.accuracy !== undefined) {
          const pct = suite.latestRun.accuracy <= 1 ? suite.latestRun.accuracy * 100 : suite.latestRun.accuracy;
          parts.push(`accuracy ${pct.toFixed(1)}%`);
        }
        if (suite.latestRun.passed !== undefined && suite.latestRun.total !== undefined) {
          parts.push(`${suite.latestRun.passed}/${suite.latestRun.total}`);
        }
        if (suite.latestRun.errors !== undefined) parts.push(`${suite.latestRun.errors} errors`);
        runNote = parts.join(", ");
      }
      lines.push(`- **Eval suite \`evals/${suite.dirName}/\`** (${suite.name}): ${suite.caseCount} cases — ${runNote}`);
    }
  } else {
    lines.push("- **Eval suites:** None found under `evals/*/suite.yaml`.");
  }
  lines.push("");

  // 6. Hygiene
  lines.push("### 6. Hygiene");
  if (card.hygieneFlags.length === 0) {
    lines.push("- Clean (no leftover `Pilot.Corpusfile`, `pilot*.ts`, `.sqlite`, `.zip`, `.gz`, `.tmp`, or `.cache` files).");
  } else {
    for (const flag of card.hygieneFlags) {
      lines.push(`- WARNING: ${flag}`);
    }
  }

  return lines.join("\n");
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
      tag: { type: "string" },
      card: { type: "boolean", default: false },
      all: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help || (!values.all && positionals.length === 0)) {
    console.log(
      "Usage: bun run check:collection <org/name> [--records <sample.ndjson>] [--card [--tag <ref>]] [--json]\n" +
        "       bun run check:collection --all [--card] [--json]\n" +
        "Validates Corpusfile directives/example, README.md discovery rules, and INGEST or sampled STREAM records,\n" +
        "or prints a pre-publication Corpus Card (--card).",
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

  if (values.card) {
    const cards = targets.map((dir) =>
      generateCorpusCard({
        collectionDir: dir,
        tag: values.tag,
        recordsPath: values.records,
      }),
    );
    if (values.json) {
      console.log(JSON.stringify(cards, null, 2));
    } else {
      console.log(cards.map(formatCorpusCard).join("\n\n---\n\n"));
    }
    const totalErrors = cards.reduce(
      (sum, c) => sum + c.check.issues.filter((i) => i.severity === "error").length,
      0,
    );
    return totalErrors === 0 ? 0 : 1;
  }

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
