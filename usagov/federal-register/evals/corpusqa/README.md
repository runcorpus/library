# CorpusQA for the Federal Register

The ten questions start with reporting and public guidance about decisions
people face, from screening sales calls to booking family travel. Each
`provenance` entry identifies the independent inspiration. The `urls` point
to the individual GovInfo documents that establish the answer.

The cases cover publications from January 12, 2001 through January 10,
2025. Answers describe the rules, proposal, notice and executive order
as published. The hotel bill uses hypothetical amounts. Each answer was
checked against the corresponding [daily XML](https://www.govinfo.gov/bulkdata/FR)
before retrieval. Use a snapshot covering all ten dates.

## Baseline

The [ordered suite](suite.yaml) has SHA-256
`67bdd59f91561c0277682e1f631548f93c2d43000284096f32a2956fb63f02a3`.

## Running the suite

From `usagov/federal-register`, use `bun run evals --list` with Bun,
Node.js 24+ and `corpusevals` on the path to check discovery offline.
For a scored run, use `corpusevals corpusqa --sha256 <snapshot-hash>`.
Scoring can send evidence to paid hosted models. Reports and traces
stay under `.evals/`.
