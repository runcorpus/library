# CorpusQA for the United States Code

The [ten questions](suite.yaml) cover ten titles. They ask readers to
apply deadlines, compare fees and identify exceptions. Two cases combine
sections to resolve school enrollment and military reemployment questions.

Reporting and public guidance inspired the scenarios. Each case records
those links under `provenance` and the supporting Code sections under
`urls`. The reference answers were checked against the House XML for
[release 119-162not155](../../releases.json) independently of search
rankings. All twelve section bodies matched the local review snapshot.

The ordered suite has SHA-256
`fbb88e9155b9113c46a9c30b05c151ab630143cb46ba0c3bbf6d1fc7b59e77a3`.

## Run

From `usagov/usc/`, with Bun, Node.js 24+ and `corpusevals` from
`@corpusd/evals` on your path, run `bun run evals --list` to check the
cases offline.

Scoring sends questions, evidence and answers to paid hosted models by
default. Obtain approval first. With the local daemon running, use
`bun run evals` for `usagov/usc:latest` or
`corpusevals corpusqa --sha256 <snapshot-hash>` for a saved snapshot.
The agent can open live House pages that have changed since the release.
Reports and traces stay under `.evals/` in this directory.
