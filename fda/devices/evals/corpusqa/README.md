# CorpusQA for FDA Medical Devices

The [suite](suite.yaml) keeps ten cases per source in their original order.
Public reporting, guidance and manuals inspired the questions before FDA
record lookup. Each case retains its original provenance and evidence URLs.
The sample covers questions the retained fields can answer.

## 1–10 · Device listings

The American Diabetes Association’s consumer guide and public device manuals
inspired questions about diabetes equipment, pacemakers, hearing devices, blood
pressure monitors and emergency equipment. Models or accessories distinguish
similar listings. The reference combines the full release and subsequent daily
changes.

Original suite SHA-256 `6a8b36dd4539ca2af9eeef24344dd6836f67fafb73235e7cc82916cc5165aa7c`

## 11–20 · 510(k) decisions

MedTech Dive coverage and the American Diabetes Association consumer guide
prompted questions about decisions for diabetes devices, an infusion system and
an MRI scanner. The cases distinguish clearance types and multiple filings for
the same model.

Original suite SHA-256 `0505be59363b2dfe8f31ef519cca6762c6ac44cdcee685017af598f605ebb6e0`

## 21–30 · Premarket approvals

National Cancer Institute, American Heart Association, Mayo Clinic and Cleveland
Clinic publications inspired the selection of cancer tests, heart implants and
hearing devices. The comparisons use original decisions, excluding later
supplements.

Original suite SHA-256 `c4aa8572eecbe104ec01cdda9f99714dd5756178274a1dd85a114c86af21570f`

## 31–40 · Device classifications

Patient guidance on home monitors, implanted devices and endoscopy inspired a
comparison of product codes, risk classes, implant flags and regulations. The
questions concern device types across brands.

Original suite SHA-256 `7fd6ea0929b47c4c9d8844db90cafd3af6e705ee91705eae47c9dfbd2a90ac88`

## Combined snapshot

The December 1, 2026 AccessGUDID baseline includes updates through
December 25. All three openFDA exports are dated December 25, 2026.
Scores from separate indexes apply only to their original snapshots.

* AccessGUDID baseline SHA-256 `96c9b422fdf7dedf94ba603b418e03b2ac1ba7333585aee30c0389545d8224a1`
* 510(k) decisions SHA-256 `e4a0f10f33e1620541994d3665afd5852ba1fae772088d555ffa9c773b52241f`
* Premarket approvals SHA-256 `e9b38d9fb8dd2b9e37f50bfa9080930a6e2e8bab1ffd90931938ddacd0be2b09`
* Classifications SHA-256 `7b002af495e1f3306ab76e6b10ad4814c86de2d054ae83221544d406f118c102`
* V1 snapshot `3cf0ddd3eb0b6da6d1f63824d3fd51c0dddefc6151a51465539686bda77550fc`
* Suite SHA-256 `f1808bfb78d92e8c885e44f6b150accc2037916b6c5f58586ddd6f58e36f5f12`

With Bun, Node.js 24 or later and the shared `corpusevals` runner, use
`bun run evals --list` for offline discovery. `bun run evals` evaluates the
local tag with hosted models. Live pages may change after the reference
release. Keep reports and traces in the ignored `.evals/` directory.

## Update archives

The weekly archives contain the daily files. These SHA-256 digests pin the
updates applied after the baseline.

* `gudid_weekly_update_20261130_20261204.zip`
  `e168a7955e3dac08307ba5665b828b64cf5a567d4ce35b5bb8d925a5504ac73e`
* `gudid_weekly_update_20261207_20261211.zip`
  `266e58b3cd5885423b6394a107458d25504e1260a10973c8846336c87d41180c`
* `gudid_weekly_update_20261214_20261218.zip`
  `5beb986069fa63168d55bfd6c6b52fa9e467d1409aad68c1efb0e843a4701438`
* `gudid_daily_update_20261221.zip`
  `a8b52a9b6c65934bb3a208237229d65ce53ed8a626a5a28276178dc3389d11eb`
* `gudid_daily_update_20261222.zip`
  `d00bb26bad44716f2db7a31b7e6099d0b8421b84fe3a448f02795ac2c8905d24`
* `gudid_daily_update_20261223.zip`
  `d91f190896e9901d56b612e928e51aaf521e68e2337df323015402b439cb34ef`
* `gudid_daily_update_20261224.zip`
  `2bb3ae6e1e7a41420c32acf3d2b7d6f8f78a431e993f8c0e92281d08c3962c3c`
* `gudid_daily_update_20261225.zip`
  `14e5f1d3273d3385c37bdf0071274474e52bc1f3c2c12b2afcc227e1aa43727c`

## Reference correction

The first device listing run used suite SHA-256
`d8455279dad5f161917ca6cf273984fac14bf3fddb0aadf89b958a9e8ecd4cc7` and scored
9 of 10 with no execution errors. Question 10 asks for one LIFEPAK
15 model. Its original reference gave only 99577. Checking the release
confirmed three other valid models. The reference now lists all four with
supporting records. The questions, provenance and order are unchanged.
