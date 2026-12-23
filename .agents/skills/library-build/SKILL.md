---
name: library-build
description: Create, review, run or resume a Library collection build. Use for Corpusfile and stream.ts changes, static Markdown ingestion, document metadata, collection README writing and review, and build verification.
---

# Library builds

Follow [AGENTS.md](../../../AGENTS.md) for package layout, document requirements
and testing. Start with the collection's `Corpusfile` and representative source
records, including sparse records.

## Map the source

- Identify what one document represents and choose a stable canonical URL.
  Keep independent searchable text in the body. Include only useful, verified
  fields in metadata.
- For local Markdown, supply `url`, `title` and `description` in frontmatter
  and use [INGEST](../../../_/helloworld/Corpusfile) directly.
- For processed sources, let the collection's `stream.ts` choose how to map,
  normalize and validate its records. Keep these decisions local to the
  collection. Reserve stdout for the stream protocol and send reports to stderr.
- Document the source, field mapping, fallback choices and resume behavior in
  short `Corpusfile` comments. Keep the example consistent with actual output.

## Choose titles and descriptions

1. Check the publisher's native title and description independently. If either
   is missing or unusable, derive that field deterministically from verified
   facts about the same record. For example, a dataset's subject, geography
   and date range can explain its coverage.
2. Convert to plain text, trim and collapse whitespace. Shorten each field at
   a word boundary within 255 Unicode code points, counting any ellipsis.
   Count code points rather than JavaScript UTF-16 code units. Preserve the
   original source and searchable body.
3. Validate both final fields on every document, including metadata-only
   records. Reject blanks, invented details, bare IDs, placeholders and
   descriptions that duplicate the title after normalization or truncation.
4. Report native, derived and missing counts separately for each field. If a
   gap remains, stop and report the affected records and sources checked.
   Never skip a record or advance a checkpoint past it to make a build pass.

## Write or review the collection README

Read the [English Wikipedia README](../../../wikimedia/enwiki/README.md)
as the reference. Write a concise GitHub-style overview for someone deciding
whether the collection covers their subject. Use the collection name as the
heading. Lead with what makes the material distinctive. Omit the collection
identifier and the link to its own repository directory. Link directly to
the original source where it helps readers.

Choose headings and paragraph lengths that suit the subject. A short
collection may need only a few paragraphs. Cover these points where useful.

- **Coverage** describes the subject matter, geographic or time boundaries
  where relevant, the unit of each record and meaningful exclusions.
  Explain what is searchable in plain language where useful. Omit separate
  records or metadata sections, field tables and lists of schema keys.
- **Source and updates** links to the publisher or dataset and explains how
  changes reach the collection. Only state an update frequency if verified.
- **Attribution** preserves applicable credits and approved licensing notices.

For collections included in [Corpus Index](../../../_/index/Corpusfile),
review the entire published README as searchable text. Remove sample queries,
incidental names and unrelated terms that could attract irrelevant matches.
Keep subjects, places and organizations that genuinely define coverage.
Leave commands, parser versions and checkpoint mechanics in the build files.

### READMEs outside discovery

The [catalog filter](../../../_/index/registry.ts) excludes two collections
by exact ID. Both remain available by direct reference. Other collections
under `_/` still participate in discovery.

- [Corpus Index](../../../_/index/README.md) skips itself to avoid sending
  readers or agents back to the catalog. Explain how to choose a collection,
  search its documents for evidence and write a discoverable README.
- [Hello, World!](../../../_/helloworld/README.md) is a teaching example.
  Explain its purpose, how Markdown becomes searchable and how CorpusQA
  checks retrieval and answer quality.

## Resume safely

Look for source partitions or stable cursors before the first large import.
Define the source version, processing order and last safe checkpoint. See
[Corpus Index](../../../_/index/Corpusfile) for a cursor example. Apply the
same mapping and validation to full imports, incremental updates and recovery.
For change feeds, verify continuity with the saved cursor. If history has
expired, report the gap and the baseline needed to recover.

## Verify the build

Run the available typecheck and existing tests. Use a small real import and
compare saved documents with their sources. Include native, derived and
shortened examples where available. Check that counts reconcile with the
input. For resumable builds, interrupt and resume a pilot, then repeat it
against unchanged input. Check for missing or duplicate documents and
unexpected changes.
