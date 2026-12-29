# AGENTS

When available, use `library-build` for collection builds and README writing
or review, `corpus-card` for pre-publication reviews and handoffs, and
`library-corpusqa` for creating, reviewing, running or reporting CorpusQA
evaluations.

## Package layout

Each V1 collection lives in `<org>/<name>/` as a Bun workspace with a
`README.md`, `Corpusfile`, and `package.json` exposing `build` and `push`.
Document the source, document mapping and any resume behavior in short
`Corpusfile` comments. Include one commented JSON example immediately above
`INGEST` or `STREAM`. Mark shortened bodies. Keep build commands in
`package.json` and CI details in workflows. Skip separate build guides.

- For local Markdown, follow [Hello, World!](_/helloworld/Corpusfile).
  Use `INGEST` and call `corpus build` directly from the package script.
  A static collection needs no TypeScript wrapper or empty test script.
- For source processing, use TypeScript and Bun. Include `tsconfig.json` and
  `typecheck` (`bun check`). Add `test` (`bun test`) only if the package has tests. See
  [Corpus Index](_/index/Corpusfile) for a resumable `STREAM` producer.
- Keep temporary build working directories, source caches, and isolated test
  stores under `.scratch/` (gitignored). Never place temporary files, stores,
  or credentials inside `.git/`.

## Documents

- Use a stable canonical `url` as document identity, a lean allowlisted
  `meta` object, a `body` for independent source text, and clean discovery
  `labels` (`name`, `description`, and optional `region` / `language`).
- Every document, including metadata-only records, must have a meaningful
  `meta.title` and `meta.description`. Each must be nonblank plain text of
  at most 255 Unicode code points. The title identifies the record. The
  description explains what it covers without repeating the title.
- Prefer publisher-provided values. Derive missing values deterministically
  from verified source facts. Each collection's `stream.ts` owns its mapping
  and validation. For static Markdown, supply both fields in frontmatter.
  Report unresolved gaps before proceeding. Never silently omit a field or
  drop a document.
- In the Corpusfile, use `LEXICAL` to select searchable fields. Keep
  `BODY store=false` for transient text. Use `BODY store=true` when readers
  need the original body through `corpus get-body`. Omit the body when
  there is no independent text. Avoid duplicating metadata in it.
- Publish a `latest` tag (directly or as an alias) so `corpus add` can resolve
  the default snapshot, including for collections excluded from discovery.

## Collection READMEs

Use [English Wikipedia](wikimedia/enwiki/README.md) as the reference for
tone and level of detail. Use the collection name as the heading. Open with
what makes the material distinctive. Omit the collection ID and repository
self-link. Let the subject guide the headings and structure. Describe
coverage, source updates and attribution where applicable.
Explain what is searchable in the coverage prose. Omit metadata tables,
field lists and separate records sections.

[Corpus Index](_/index/Corpusfile) searches the entire published README of
each included collection. Use terms that describe the collection. Leave out
sample queries, illustrative names, keyword lists and CLI tutorials. Keep
build commands, implementation details, snapshot counts and hashes out of
the README. Avoid "in the Corpus Library" self-references and unapproved
legal or licensing claims.

The [discovery exclusions](_/index/registry.ts) apply only to the catalog.
Both collections remain directly accessible.

- [Corpus Index](_/index/README.md) excludes itself so discovery cannot
  return the catalog as its own result. Its README explains how readers
  and agents find collections and how publishers make them discoverable.
- [Hello, World!](_/helloworld/README.md) is a demonstration collection.
  Its README can explain the Markdown build and retrieval evaluations
  without introducing tutorial terms into discovery results.

## Testing

**Prefer zero new tests.** Start with `bun run typecheck`, existing tests
and a small real run. Inspect representative output. If these checks cover
the risk, stop there.

Add a focused unit test only when you can name a consequential failure
those checks could miss. Examples include silently dropping or duplicating
documents, leaking unexpected fields into public metadata, or advancing a
cursor past unprocessed data. For a regression, reproduce the bug first.

Prefer extending an existing case. Keep fixtures small and assert observable
results, such as the documents emitted or the last safe checkpoint. Avoid
overlapping cases and assertions about internal call order or batch sizes.
Do not write fake-daemon mocks, CLI flag-parsing tests or tests for thin
wrappers. Never add tests just to satisfy a script or coverage target.

## Build handoff

After validating each collection build or refresh, run
`bun run check:collection <org/name> --card` from the repository root on the
build host before pushing or cleaning up. Keep the build daemon running and
the snapshot available for the check.

Verify the results and include the complete six-section Markdown Corpus Card
for each collection inline in the final reply, even if the push is deferred
or skipped. If blocked, keep all six sections and explain any fields marked
`unverified`. Report readiness separately from publication status. For a
published collection, verify the registry tag resolves to the reviewed
snapshot and link the tag.
