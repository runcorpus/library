# SEC Filings

Annual and quarterly reports describe how companies operate, the risks they face and how their financial results have changed. Current reports document events such as acquisitions, leadership changes and earnings announcements.

## Coverage

The collection covers original Forms 10-K, 10-Q and 8-K in the [SEC EDGAR master indexes](https://www.sec.gov/Archives/edgar/full-index/) from 1994 onward. Search the stored text of the primary report alongside the issuer, form, filing date, Central Index Key and accession number. Reporting periods and 8-K item numbers are searchable when available.

Each accession appears once, including joint filings. Links lead to the primary document or, for older filings, the original submission. Where EDGAR provides only a notice for a paper filing, the record identifies the notice and preserves the reference to the paper original. Some SEC submissions contain only a header, a page reference or a placeholder in the primary section. Others have no visible text or no document matching the indexed form. In those cases the description explains the gap and only the filing details are searchable. Amendments, separate exhibits and attachments are excluded. An earnings release filed only as an exhibit will therefore be absent.

## Sources and updates

Historical text comes from [TeraflopAI’s SEC-EDGAR dataset](https://huggingface.co/datasets/TeraflopAI/SEC-EDGAR), a collaboration between Teraflop AI, Datamule and Eventual, distributed under the [Apache License, Version 2.0](https://huggingface.co/datasets/TeraflopAI/SEC-EDGAR/raw/43de32c4c3cd4a56c26757345a4ec6db04fccda0/LICENSE). This collection selects the three report types, reconciles accessions against EDGAR and replaces archive metadata with SEC filing information. It fills gaps using [daily EDGAR archives](https://www.sec.gov/Archives/edgar/Feed/) and individual [SEC submissions](https://www.sec.gov/search-filings/edgar-application-programming-interfaces).

Nightly updates compare the quarterly indexes and filing histories with the previous snapshot to pick up new filings, corrections and withdrawals. The SEC describes reuse of public filings in its [permissions guidance](https://www.sec.gov/about/webmaster-frequently-asked-questions). For unusually large fixed-width reports, repeated spaces and tabs are collapsed while retaining line breaks. Plain text can lose table layout and other formatting. Consult the linked filing for the original presentation.
