# CorpusQA for Overture Places

The [first ten questions](suite.yaml) use twelve places from eight
countries. They cover two pickups in one shopping mall, identification by
street address, an airport without a street address, postal details in
Japanese and Spanish, temporary and permanent closures, a national park's
mailing address, a comparison of lighthouse latitudes and directions to a
stadium.

## Selection and evidence

Visitor guides, store directories and local reporting prompted the questions.
Each case links to its inspiration separately from the Overture Explorer URLs
that identify the supporting places. The cases form a small, deliberate
sample of lookup tasks. They do not estimate accuracy for all regions.

Candidates came from two sampled row groups per file in the
[Overture Places release](https://docs.overturemaps.org/guides/places/).
Before running retrieval, we checked each reference against the original
GeoParquet row and its mapped metadata. Coordinates are rounded only where
the question asks for it. Closure answers describe the named listings in
the pinned release. Live listings and businesses at the same address can
differ.

- Source release `2026-12-16.0`, theme `places`, type `place`
- Snapshot SHA-256 `8db021a6003812971218edccea82d6e9d3847da51d9ab7b4c0fc729bb7feceed`
- Ordered suite SHA-256 `6b1a149b57dbf8a29770660842ad67610c24e8392f1347db908746f8597663fa`

## Reproduction

Use Bun, Node.js 24 or later and the shared `corpusevals` executable from
`@corpusd/evals`. From the collection directory, `bun run evals --list`
checks discovery offline. For a scored run, verify that the local
`overturemaps/places:latest` matches the snapshot above and run
`bun run evals`. The default answer model and judge use hosted inference.
Keep the first ten cases in order and append new cases after them.
