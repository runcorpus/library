# CorpusQA for FDA Recalls

The [suite](suite.yaml) keeps ten questions per source in the original order.
Public reporting and guidance inspired the questions before record lookup.
The cases are a deliberate sample of questions the retained fields can answer.
Each case includes its provenance and the FDA records supporting its answer.

## 1–10 · Drug enforcement

Consumer alerts, news releases and pharmacist notices prompted checks of
contamination, potency, labeling and device defects. Initiation dates come from
enforcement reports and may precede the public announcements.

Question 7 retains the corrected reference for event 86343. The original
reference omitted Class I reports under the spelling “Nature Throid”.
The question, provenance and order were unchanged.

Original suite SHA-256 `8ebf37a7bc740d7ee5d1bc24413054a70e492024fc605daf701f5ce2c900abf4`

## 11–20 · Food enforcement

CDC investigations prompted questions about contaminated food, including
produce, peanut butter, flour and ice cream. The sample distinguishes product-
specific recall dates and classifications from outbreak announcement dates.

Original suite SHA-256 `d8a2523eed2d30a3a385b8c2b77d73f47f1878bebba2f587c7fe4034064d4b8f`

## 21–30 · Device recalls

MedTech Dive reporting prompted questions about equipment failures, packaging
and interactions between devices. The cases distinguish the reported hazard from
any later regulatory or legal action.

Original suite SHA-256 `093fa9d39c8c2b4f7e6853786cc79f912569ff0cbf48b3716b2ae867f0c7f52f`

## Combined snapshot

The openFDA exports are dated December 25, 2026. Scores from separate indexes
do not measure retrieval from the combined snapshot.

* Drug enforcement archive SHA-256 `afa0ced424e3c2ded6e8fb523c87059211f34f3b1b9048a95cb88dbfaae268eb`
* Food enforcement archive SHA-256 `09399159eb2277623f0cf9269cbe4af1932366ef2d53a48765b1111c66ff8326`
* Device recalls archive SHA-256 `86a95659ec92c9a7b82e8b533bac60295299c73497b10f0dfc875c574fc28707`
* V1 snapshot `b4f7ad272b86d32181c08ba7e2e10d2d382a077c754e177cc3d5c0d3d91d7cdc`
* Suite SHA-256 `2f192a2d3a559f574b5d9213be3131209c609bff882469875fa12568d4430830`

With Bun, Node.js 24 or later and the shared `corpusevals` runner, use
`bun run evals --list` for offline discovery. `bun run evals` evaluates the
local tag with hosted models. Live pages may change after the reference
release. Keep reports and traces in the ignored `.evals/` directory.
