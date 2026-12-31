# CorpusQA for SEC Company Facts

The [ordered suite](suite.yaml) contains ten questions about 18 quarterly
reports. Earnings releases and financial reporting prompted comparisons
across fiscal quarters, changes in operating income and earnings per share,
and the distinction between consolidated results and income attributable
to the parent. Each case records its inspiration separately from its evidence.

## Reference checks

The ten questions, answers, order and provenance are unchanged. All 18
evidence URLs now point to the filing indexes that identify Company Facts
documents. Each SEC index links to the corresponding primary 10-Q.

Each answer was checked against the SEC's [Company Facts and Submissions
archives](https://www.sec.gov/search-filings/edgar-application-programming-interfaces)
and the published snapshot. The checks matched each accession, issuer CIK,
form, filing date and reporting period to the stored metadata and fact table.
Quarterly comparisons use the original filings and single-quarter date ranges.
The amounts use USD or USD per share. Consolidated net income uses
`ProfitLoss`, while income attributable to the parent uses `NetIncomeLoss`.

## Frozen inputs

- Published snapshot SHA-256 `0e43b612672c1aae042fa251ceda4b3b53afe8a96dc57ecdb2aad4b9ed648d4b`
- Company Facts ZIP SHA-256 `2f8295dabdc63e1f60d64e0886c16ef11b44d6afd17f36ed40b5241b94953609`
- Submissions ZIP SHA-256 `a3f5e97bb05caab17a1c88096d2521495ad611174edcb1ae7a42cc9d0b8cb39d`
- Suite SHA-256 `061ce5d09fb600cbea4f24890ed4c882799100940881f709ace7140616c4385e`

With the shared `corpusevals` executable from `@corpusd/evals`, Bun and
Node.js 24 or later, run `bun run evals --list` from the collection directory
to check discovery offline. For a scored run, use `corpusevals corpusqa --sha256`
with the published snapshot digest above. Append new cases after the first ten.
