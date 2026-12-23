# AGENTS

Use [library-build](.agents/skills/library-build/SKILL.md) when creating,
changing, reviewing or resuming a collection build.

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

## Documents and README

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
- Publish a `latest` tag (directly or as an alias) so default `corpus add`
  and `_/index` discovery work unambiguously.
- Keep `README.md` factual and concise: explain coverage, search usage, and
  result fields without build commands, snapshot counts or hashes,
  "in the Corpus Library" self-references, or unapproved legal or licensing
  claims.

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
