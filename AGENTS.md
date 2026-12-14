# AGENTS

## Package layout

Each V1 collection lives in `<org>/<name>/` as a Bun workspace with a
`README.md`, `BUILD.md` (`Ingest` and `Source / Dataset`), `Corpusfile`, and
`package.json` exposing `build` and `push`.

- For local Markdown, follow [Hello, World!](_/helloworld/BUILD.md).
  Use `INGEST` and call `corpus beta build` directly from the package script.
  A static collection needs no TypeScript wrapper or empty test script.
- For source processing, use TypeScript and Bun. Include `tsconfig.json`,
  `typecheck` (`bun check`), and `test` (`bun test`). See
  [Corpus Index](_/index/BUILD.md) for a resumable `STREAM` producer.

## Documents and README

- Use a stable canonical `url` as document identity, a lean allowlisted
  `meta` object, a `body` for independent source text, and clean discovery
  `labels` (`name`, `description`, and optional `region` / `language`).
- In the Corpusfile, use `LEXICAL` to select searchable fields. Keep
  `BODY store=false` for transient text. Use `BODY store=true` when readers
  need the original body through `corpus beta get-body`. Omit the body when
  there is no independent text. Avoid duplicating metadata in it.
- Publish a `latest` tag (directly or as an alias) so default `corpus beta add`
  and `_/index` discovery work unambiguously.
- Keep `README.md` factual and concise: explain coverage, search usage, and
  result fields without build commands, snapshot counts or hashes,
  "in the Corpus Library" self-references, or unapproved legal or licensing
  claims.

## Testing

Do not write tests by default. Add a focused unit test only when a bug could
slip past `bun run typecheck` silently:

- **Public data contracts:** validating human-edited inputs (such as
  `feeds.yaml`) or allowlisted document `meta` and corpus `labels`.
- **Non-trivial pure or stateful logic:** parsing, normalization,
  deduplication, window cutoffs, or cursor and file preservation.
- **Bug regressions:** reproducing a concrete failure before fixing it.

Do not write fake-daemon mocks, CLI flag-parsing tests, or tests for thin
wrappers—verify those with `bun run typecheck` and a real run.
