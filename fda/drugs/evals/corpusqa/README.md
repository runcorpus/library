# CorpusQA for Drugs@FDA

The [ten questions](suite.yaml) start with reporting by the Associated
Press and CIDRAP, NIH publications and guidance from patient organizations.
The selection covers launch announcements, changes in availability,
supplemental decisions and comparisons of formulations. Four questions
require two FDA applications each. This is a small, deliberately varied
sample of named products.

## Selection and verification

For this replacement baseline, the questions, order and provenance were
fixed before looking up the products in the FDA release. Each provenance
note explains how the public source inspired the question. All ten questions
were retained. Reference answers were checked against the original
December 25, 2026 openFDA archive (SHA-256
`b6403ebbb943f28bd599848853a4a1e33166c7395aa3cb6217e7edfd44d1d2a3`) and all fourteen
application records in the saved snapshot before measuring retrieval.

The ordered question set has SHA-256
`54a6f41a266b792a42a4b06fca2bb0b5f1878d0ff8f6061d4aae8b728efe2f6b`.
To reproduce those bytes from parsed YAML, use
`JSON.stringify(evals.map(({question, provenance}) => ({question, provenance})), null, 2) + "\n"`.

* Suite SHA-256 `e67908a1b6c482b5792254b7453901264213c68dfbb30920b3214c5ace277d39`
* Local V1 snapshot `1240d1aabc2541957820d99f6d10f01b2f5cedca2a37070e26279f8f2a4c20b4`

The earlier smoke test selected products from FDA records before collecting
news sources. Its suite digest was
`7e61563f75687db9129c3bf06e9c642de7a2f22ece967debca7105061de055bc`.
Its results belong to a different question set.

## Run

From the collection directory, use Bun, Node.js 24+ and the shared
`corpusevals` executable. Run `bun run evals --list` for offline discovery
or `bun run evals` against the local tag. The default answer and judge
models use paid hosted inference with questions, evidence and answers.
The agent can open live sources that may differ from the pinned release.
Keep reports and traces in the ignored `.evals/` directory.
