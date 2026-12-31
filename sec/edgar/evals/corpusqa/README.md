# CorpusQA for SEC EDGAR

The [ordered suite](suite.yaml) asks ten questions about 18 filings from
1995 through 2025. Issuer announcements, news coverage, SEC guidance and
public records prompted the questions. Each case links to those sources
separately from the EDGAR records that support its answer.

The cases test whether a reader can distinguish filing dates from reporting
periods, find original and amended filings, and identify the parties to
ownership disclosures and contested proxies. They also cover IPO registration
and withdrawal, 8-K item numbers, foreign annual reports and institutional
holdings. The answers use filing metadata. The Microsoft case counts elapsed
calendar days, excluding the start date.

## Reference snapshot

The reference uses the December 26, 2026 build, covering SEC master indexes
from January 1994 through December 23, 2026. Filing identities and dates were
checked against the retained [quarterly indexes](https://www.sec.gov/Archives/edgar/full-index/).
The [Submissions archive](https://www.sec.gov/Archives/edgar/daily-index/bulkdata/submissions.zip)
supplied reporting periods and item numbers. The evidence URLs come from
the verified metadata export, including the single canonical URL used for
each filing indexed under multiple CIKs.

- Source version `edgar/1/b9123f337187aec37f17889cda10ea1239121246ab1e51308240e473de5f9f52`
- Corpus snapshot SHA-256 `4e0f58ec1ebe6e31b44feb3c7c6071d014187ba6dd4adfafa49bbf783cf720cb`
- First ten cases, suite SHA-256 `0f1f83645abddf23efacd3ad18474057a205e49150c346b4cb2d572c7a6e9d4e`

## Reproducing the suite

Use the shared `corpusevals` executable from `@corpusd/evals` with Bun and
Node.js 24 or later. From the collection directory, `bun run evals --list`
checks discovery offline. For a scored run against the reference, make the
snapshot available to Corpus and select it with `corpusevals corpusqa --sha256`
and the digest above. Preserve the order of the first ten cases when adding
new questions.
