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
- **Partitioning & incremental refresh:** what one upstream partition is (year,
  file, title, day, or feed window), how `stream.ts` streams through one
  partition at a time without retaining raw archives on disk, and how scheduled
  refreshes update incrementally after the initial build.
- **Blockers:** concrete missing inputs only (registration/API key, large
  storage/compute capacity, or an unresolved scope split).

**No pilot-and-stop:** treat small-sample runs as an internal verification step
only. Once your internal sample confirms the mapping, metadata, and resume
behavior, pivot directly to the full build plan instead of stopping at a toy
pilot unless blocked on cost, credentials, or an unresolved scope decision.

## Build scratch files

- Keep temporary downloads, build caches and isolated test `CORPUS_HOME`
  directories in `.scratch/` at the repository root. Never put them in
  `.git/` or `/tmp/`.
- Stop temporary daemons before removing their stores. Preserve any inputs
  and checkpoints needed to resume the build.

## Map the source

- Identify what one document represents and choose a stable canonical `url` as
  document identity. Strip tracking query parameters (`utm_*`, `fbclid`,
  `gclid`, `mc_cid`, `mc_eid`, `ref_src`, etc.) and keep credentials out of
  URLs. When distinct documents share a source URL, use a fixed, descriptive
  lowercase `#fragment` so ingestion does not overwrite one with another.
- Exclude out-of-scope record classes explicitly (for example, correction
  notices, supplementary attachments, or unrelated award types) and strip any
  restricted identifiers from structured columns and free text. Construct a
  sanitized allowlisted record first. Build every output field, including
  `body.data`, from that record. Never copy raw descriptions back into the
  body after redaction. Check the serialized output for restricted keys and
  values and preserve verified facts such as signed amounts or dates.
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

## V1 Corpusfile and STREAM format

Every STREAM collection needs `Corpusfile`, `README.md` and `stream.ts`,
including incremental feeds. Every recipe must set `LABEL name` and
`description` and declare `STREAM` or `INGEST`. Even for a recipe-only task,
include the planned input directive and document any missing producer.
A coverage brief describes the collection and is never the document input.
Adapt this complete recipe to the source.

```text
LABEL name="River Gauges" description="Find daily river levels by station and date."

# One reading per station and day from the daily export.
# Use the station and date for the title and the measured level for the
# description. Stop on missing measurements. Replay the whole file on retry.
# Example document
# {"url":"https://example.org/gauges/7/2025-03-01","meta":{"title":"Station 7 on 1 March 2025","description":"The river level was 2.3 metres."}}
STREAM bun stream.ts
```

Emit the example's shape as one JSON object per line. Put `title` and
`description` inside `meta`. A document has no `op` or `labels`. Keep the
command tokens separate and use environment variables through `process.env`
in the producer. For example, when given `SOURCE_FILE`, read
`process.env.SOURCE_FILE` and test from the collection directory with that
variable set and no positional arguments.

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
   separately and retain only sanitized searchable text in the body.
3. Validate both final fields on every emitted document, including
   metadata-only records. Reject blanks, invented details, bare IDs,
   placeholders, and descriptions that repeat the title after normalization or
   truncation. Compare plain text before choosing a fallback and again after
   shortening. Follow `normalizeComparable` in `scripts/check-collection.ts`
   for the comparison only. Normalize Unicode (NFKC), lowercase, replace
   punctuation with spaces, collapse whitespace and trim. A title followed by a
   period still repeats the title. Try the next verified fact in that case.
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

## Resume, stream-through, and retry safely

- **Stream-through by default (no pre-download hoarding):** `stream.ts` must
  fetch, parse, emit NDJSON, record `{"op":"label",...}`, and emit
  `{"op":"flush"}` **one upstream partition at a time** — streaming in memory
  or using at most one temporary partition file deleted immediately after its
  `flush`. Keep local disk usage O(1 partition), not O(whole dataset). Do not
  add a separate `download.ts` pre-stage or mirror the full raw dataset to disk
  or SQLite unless upstream only exposes one unpartitioned monolith (justify
  that exception explicitly in the Scope & Sizing Brief).
- **Incremental and resumable from day 1:** every `STREAM` producer must read
  stdin context (`{ sha256, labels }`), skip already-ingested partitions or
  cursors, emit only new/changed documents plus `delete` ops, and checkpoint at
  each validated partition boundary so the exact same `stream.ts` recovers from
  interruptions and powers scheduled incremental refreshes.
- Look for upstream partitions or stable cursors before the first large import.
  Define the source version, deterministic processing order, and last safe
  checkpoint. Advance the cursor only after a complete unit is validated.
- For a windowed change feed, read the single JSON context from stdin
  (`const { sha256, labels } = JSON.parse(await Bun.stdin.text())`).
  An all-zero SHA-256 denotes a fresh base. Resume from the saved
  `labels["source.cursor"]` on an existing base after checking source identity.
  For a feed that returns one sync window per request, process that window
  and exit. Distinguish pagination within a window from the next sync.
  Use the same document shape as the full import, for example
  `{ url: item.url, meta: { title: item.title, description: item.description } }`.
  Emit documents and any `{"op":"delete","url":"https://example.org/old"}`
  operations before a separate `{"op":"label","labels":{"source.cursor":"…"}}`
  with the returned cursor. Verify that restarting with this context reads
  only the next changes and that an unchanged window emits no mutations.
- Retry transient upstream timeouts, socket errors, and HTTP 429/5xx responses
  during both fetch **and** response body reads, with bounded backoff.
- **Eliminate obvious `stream.ts` bottlenecks before long runs:** during the
  small-sample or early partitions, watch docs/s, CPU usage, and wait time. If
  `stream.ts` is starving ingestion — e.g. serial one-at-a-time HTTP fetches,
  blocking downloads/retries while `corpus build` sits idle, synchronous
  decompression/parsing stalling stdout, or re-processing unchanged partitions
  despite upstream validators/dates — optimize `stream.ts` with bounded
  concurrency, prefetch/pipelining, and conditional skipping (respecting
  upstream rate limits and deterministic partition order) before running a
  multi-hour build. Measure before/after on the same sample and preserve exact
  document counts and output.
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
4. Remove temporary pilot scaffolding (`Pilot.Corpusfile`, `pilot*.ts`) and
   stop pilot-owned daemons. Preserve inputs needed for the full build.
5. Proceed to the full build unless blocked. After validating each build or
   refresh, run `bun run check:collection <org/name> --card` from the repository
   root on the build host before pushing or cleaning up. Keep the build daemon
   and snapshot available for the check. Follow
   [corpus-card](../corpus-card/SKILL.md) to verify all six sections, including
   document and exclusion counts.
6. Include the complete six-section Markdown card for each collection inline
   in the final chat reply, even for build-only work, refreshes or deferred
   publication. Report readiness separately from publication status. If
   published, link the verified tag. If blocked, keep all six sections and
   mark unknown fields `unverified` with the reason.
