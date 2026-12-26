---
name: library-corpusqa
description: Create, review, run or report CorpusQA question-answering evaluations for a Library collection, including question provenance and source verification.
---

# CorpusQA

Read the collection's Corpusfile and source mapping.

## Write the cases

Keep one ordered `evals/corpusqa/suite.yaml` with `name: CorpusQA` and an
`evals` list. Start with ten distinct cases across the collection's subjects.

- Use news and public guidance to find realistic questions. Record the links
  in `provenance.sources` and explain the inspiration in `provenance.note`.
  Never mine private conversations, search history or known retrieval failures.
- Write a natural `question` with the details needed to distinguish plausible
  answers. Include dates, units or other constraints when they affect the result.
- Verify the concise `answer` against the retained source independently of
  search results. Put the exact supporting document URLs from the collection
  in `urls`. Check that the importer retained the evidence for every part.
- Freeze the cases and order before measuring retrieval. Record selection,
  source version and the file's SHA-256 in the suite README. Append to extend
  the list. Preserve earlier results if a correction requires a new baseline.

## Check and score

Always start from `suite.yaml` and the shared `corpusevals` executable from
`@corpusd/evals` (with Bun and Node.js 24+). Do not write bespoke one-off
evaluation or scoring scripts for CorpusQA or standard IR/QA suites unless the
suite's explicit scope requires a custom workflow. Set the package's `evals`
script to `corpusevals corpusqa -t <org>/<name>:latest`. From the collection
directory, run `bun run evals --list` to validate discovery offline.

Use `bun run evals` for the local tag or `corpusevals corpusqa --sha256 <hash>`
for a saved snapshot. The shared agent searches metadata and can open live
links. Flag discrepancies with retained text and keep the verified reference.

Keep reports and traces in the suite's ignored `.evals/`. Report accuracy
and execution errors separately with the snapshot, case checksum, runner
revision and model settings. Count only correct answers as passes. Report
CorpusQA-10, -100 or -1000 only after running that entire ordered prefix,
including misses and errors.
