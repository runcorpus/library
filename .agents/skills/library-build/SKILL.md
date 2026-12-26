---
name: library-build
description: Create, review, run or resume a Library collection build. Use for Corpusfile and stream.ts changes, static Markdown ingestion, document metadata, collection README writing and review, and build verification.
---

# Library builds

Start with the collection's `Corpusfile` and representative source records,
including sparse records.

## Scope and sizing first

Before writing an importer or running a build, inspect the official upstream
source and report one concise **Scope & Sizing Brief** covering:

- **Scale:** total expected records and estimated raw download vs. indexed size
  (GB/TB).
- **Fastest official path:** prefer official structured bulk exports or
  verified publisher derivatives over slow raw HTML/PDF scraping when the
  content is equivalent.
- **Collection boundary:** whether the source maps cleanly to one collection or
  should split into separate collections (and what stays excluded).
- **Blockers:** concrete missing inputs only (registration/API key, large
  storage/compute capacity, or an unresolved scope split).

**No pilot-and-stop:** treat small-sample runs as an internal verification step
only. Once your internal sample confirms the mapping, metadata, and resume
behavior, pivot directly to the full build plan instead of stopping at a toy
pilot unless blocked on cost, credentials, or an unresolved scope decision.

## Worktree and scratch isolation

- If you are already inside a dedicated git worktree for this collection, work
  there.
- If you are on the shared `main` checkout alongside other uncommitted or
  parallel collection builds, create a dedicated git worktree under
  `.scratch/wt-<org>-<name>` (standard `git worktree add`) so parallel sessions
  never collide on `main` or `bun.lock`.
- Keep temporary source downloads, build caches, and any isolated test
  `CORPUS_HOME` directories under `.scratch/` (never inside `.git/`). Stop any
  temporary daemon and remove its `.scratch/` store before handoff.

## Map the source

- Identify what one document represents and choose a stable canonical `url` as
  document identity. Strip tracking query parameters (`utm_*`, `fbclid`,
  `gclid`, `mc_cid`, `mc_eid`, `ref_src`, etc.) and keep credentials out of
  URLs. When distinct documents share a source URL, use a fixed, descriptive
  lowercase `#fragment` so ingestion does not overwrite one with another.
- Exclude out-of-scope record classes explicitly (for example, correction
  notices, supplementary attachments, or unrelated award types) and strip any
  restricted identifiers from both structured columns and free-text fields
  while preserving verified facts such as signed amounts or dates.
- Keep independent searchable text in `body` (`{ filetype, data_type, data }`).
  Use `BODY store=false` unless readers need the original body via
  `corpus get-body`. Omit `body` when metadata already contains everything to
  search, and avoid duplicating metadata into a synthetic body.
- Define an explicit allowlist of useful, verified fields in `meta`. Keep
  build-only bookkeeping (operation IDs, local paths, cache state, parser
  diagnostics) out of public labels and metadata.
- For local Markdown, supply `url`, `title`, and `description` in frontmatter
  and use `INGEST` directly.
- For processed sources, let the collection's `stream.ts` map, normalize, and
  validate records locally. Reserve stdout strictly for the NDJSON stream
  protocol and send all progress or diagnostic logs to stderr.
- Document the source, field mapping, fallback choices, and resume behavior in
  short `#` comments above `INGEST` or `STREAM` in the `Corpusfile`. End the
  comments with one commented JSON example (`# Example document`) matching the
  actual emitted schema. Mark shortened text.

## Choose titles and descriptions

1. Inspect the publisher's native `title` and `description` independently,
   including sparse records and incremental feeds. If either is missing or
   unusable, derive that field deterministically from verified facts about the
   same record (for example, opening text, table headings/row counts when the
   lead repeats the title, or subject + geography + date range).
2. Convert to plain text (strip HTML tags, entities, and wikitext), trim, and
   collapse whitespace. Shorten each field at a word boundary to at most
   **255 Unicode code points** (count code points, e.g. `Array.from(s).length`,
   never UTF-16 `.length`), counting any ellipsis. Preserve the original source
   and searchable body.
3. Validate both final fields on every emitted document, including
   metadata-only records. Reject blanks, invented details, bare IDs,
   placeholders, and descriptions that repeat the title after normalization or
   truncation.
4. Report native, derived, and missing counts separately for each field. If an
   unrecoverable gap remains, stop and report the affected records and sources
   checked. Never silently drop a record or advance a checkpoint past it to
   make a build pass.

## Write or review the collection README

Read `wikimedia/enwiki/README.md` as the reference. Write a concise overview
for a reader or agent deciding whether the collection covers their subject. Use
the collection name as the `#` heading. Lead with what makes the material
distinctive. Omit the collection identifier (`org/name`) and any link to its
own repository directory. Link directly to the original source where helpful.

Choose headings and paragraph lengths that suit the subject:

- **Coverage:** describe the subject matter, geographic or time boundaries
  where relevant, the unit of each record, and meaningful exclusions. Explain
  what is searchable in plain language. Omit separate records or metadata
  sections, Markdown field tables, and lists of schema keys.
- **Source and updates:** link to the publisher or dataset and explain how
  changes reach the collection. Only state an update frequency if verified.
- **Attribution:** preserve applicable credits and approved licensing notices.

For collections indexed in Corpus Index (`_/index`), review the entire
published README as searchable text. Remove sample queries, incidental names,
unrelated terms, CLI commands, snapshot hashes, and checkpoint mechanics.

### READMEs outside discovery

The catalog filter excludes `_/index` and `_/helloworld` by exact ID; both
remain directly accessible:

- `_/index` explains how to choose a collection, search its documents for
  evidence, and write a discoverable README.
- `_/helloworld` is a teaching example explaining how Markdown becomes
  searchable and how CorpusQA checks retrieval and answer quality.

## Resume and retry safely

- Look for upstream partitions or stable cursors before the first large import.
  Define the source version, deterministic processing order, and last safe
  checkpoint. Advance the cursor only after a complete unit is validated.
- Retry transient upstream timeouts, socket errors, and HTTP 429/5xx responses
  during both fetch **and** response body reads, with bounded backoff.
- Apply the same mapping and validation to full imports, incremental updates,
  and recovery. For change feeds, verify continuity with the saved cursor and
  handle deleted, moved, or suppressed items cleanly without stalling. If
  history has expired, report the gap and baseline needed to recover.

## Verify and hand off

1. Run `bun run check:collection <org/name>` (plus `--records <sample.ndjson>`
   for `STREAM` collections) to verify `Corpusfile`, emitted metadata quality,
   and `README.md` discovery rules.
2. Run the collection's `typecheck` and existing tests.
3. Run an internal small-sample build and inspect native, derived, and
   shortened examples against their sources, confirming counts reconcile. For
   resumable builds, interrupt and resume once and repeat on unchanged input
   to confirm zero missing or duplicate documents.
4. Pivot to the full build (unless blocked) and finish with one concise handoff
   table: pinned source release/date, total documents, excluded counts,
   snapshot size, checks run, and commit/publish readiness.
