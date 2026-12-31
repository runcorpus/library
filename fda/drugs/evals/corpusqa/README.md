# CorpusQA for FDA Drugs

The [suite](suite.yaml) keeps ten questions per source in the original order.
Public reporting and guidance inspired the questions before record lookup.
The cases are a deliberate sample of questions the retained fields can answer.
Each case includes its provenance and the FDA records supporting its answer.

## 1–10 · Drugs@FDA applications

Reporting by the Associated Press and CIDRAP, NIH publications and patient
guidance prompted questions about launches, availability and formulation
changes. Four questions require two applications each. The original ordered
question and provenance pairs have SHA-256
`54a6f41a266b792a42a4b06fca2bb0b5f1878d0ff8f6061d4aae8b728efe2f6b`.

The original reference check used fourteen applications in snapshot
`1240d1aabc2541957820d99f6d10f01b2f5cedca2a37070e26279f8f2a4c20b4`
from the December 25, 2026 archive with SHA-256
`b6403ebbb943f28bd599848853a4a1e33166c7395aa3cb6217e7edfd44d1d2a3`.
The combined snapshot below uses a later copy of that day's archive.
The earlier smoke test selected products from FDA records first and is
excluded from this suite.

Original suite SHA-256 `e67908a1b6c482b5792254b7453901264213c68dfbb30920b3214c5ace277d39`

## 11–20 · Orange Book products

MedlinePlus drug guides prompted comparisons across strengths, dosage forms and
approval dates. The sample also checks reference drug designations and
therapeutic equivalence for specific branded products.

Original suite SHA-256 `f64b63700283f840e5efb24cda979fb190b9360dabaff03aeed404ae4dd1baa4`

## 21–30 · NDC listings

American Diabetes Association and MedlinePlus guides inspired questions about
product and package codes for medicines sold in several strengths or delivery
formats. Questions distinguish labelers, package counts and routes of
administration.

Original suite SHA-256 `bf55bf4eba5f5cd1de4176fa0fca396c4db5fbea5919bc6b7d434d5fbf524b6d`

## 31–40 · Substance identifiers

MedlinePlus and American Diabetes Association guides prompted questions about
connecting drug names to substance identifiers. The cases include common pain
relievers, anticoagulants, injectable medicines and a comparison of a base with
its citrate salt.

Original suite SHA-256 `b6a759fcbfab787a661a7e9a1358f060dd4153288f9e74d9b112b6cddd7bd1e5`

## 41–50 · Drug shortages

Package numbers from American Society of Health-System Pharmacists bulletins
were matched by numeric NDC segment, allowing for leading zeros. Dates,
availability and company names come from the frozen FDA export. They describe
historical listings and do not establish current inventory.

Original suite SHA-256 `2fc4282cea27fceeae1f1fd4c7ce38f1655e20bab329bbe7d643311fe847adb8`

## 51–60 · Complete response letters

News about investigational therapies, delayed approvals and resubmissions
inspired checks of correspondence dates, application numbers and review issues.
The dates refer to FDA letters, which can precede public announcements.

Original suite SHA-256 `8e3646d943ad87942d535bf74d2459ba8f40d30650a9129f0aa077658fa6eda9`

## 61–70 · Drug labeling

News reports, patient guides and clinical organizations inspired these ten
questions about label identity, routes and active substances. The topics and
source links were chosen before examining the label exports. During evidence
checks the Journavx question was clarified to cover two manufacturers and
the Ozempic question dropped a manufacturer absent from the structured
matches. Each reference uses the latest available revision per label set.
Questions about directions or safety warnings are outside this index.

## Combined snapshot

The openFDA exports are dated December 25, 2026. The Orange Book archive
is identified by its digest. The labeling digest hashes the JSON array of
ZIP digest and row count pairs in partition order. Earlier retrieval scores
apply only to their original indexes.

* Drugs@FDA applications archive SHA-256 `7f2cd0331456d5401119cea59daa9397d96c5fee57f04a6a572dbfc1bf032e4a`
* Orange Book products archive SHA-256 `6fcd9fda20cbfde1f089722b80e90cb1b5ff57d772685205c68b16eef9f920da`
* NDC listings archive SHA-256 `c15d608d87ff1958238228beb398649cee94b65b304f768a518e7dae43baa5f3`
* Substance identifiers archive SHA-256 `d7fefa8503e54b30829bbc34c00a7ae658259f6ca7cd3ff65d807078c5644238`
* Drug shortages archive SHA-256 `f36ce75321bda16bad68bd82142bc1eebcb33afa39d3c27d22932d607d76d2fe`
* Complete response letters archive SHA-256 `fa3657659dd6b6849b7822b37a97f83d8851aaf3b378ac68247465cbcc7b0e78`
* Labeling release SHA-256 `cdb1af05d15e5f0259062549544d72d81e78cf2d6b6296e16d98cf38ca9efab1`
* V1 snapshot `3167e253c58c7c9388bef8adad960a6be50bb2f47b06b297d927aae479922aae`
* Suite SHA-256 `5663185e05c94fa0a49d75467d9e5331a3d878e2bc80122e1664d66bc93de816`

With Bun, Node.js 24 or later and the shared `corpusevals` runner, use
`bun run evals --list` for offline discovery. `bun run evals` evaluates the
local tag with hosted models. Live pages may change after the reference
release. Keep reports and traces in the ignored `.evals/` directory.
