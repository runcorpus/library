# Corpus Library

Corpus Library is a catalog of searchable datasets and document collections
for you and your coding agent. Find sources relevant to your work, add a
collection to Corpus, and search it locally.

Each collection lives in `<org>/<name>/`. Its README explains what you can
search for and how to read a result. Its `Corpusfile` shows how source data
becomes searchable documents. See `package.json` for build and push scripts.

Use the same stable Corpus V1 release for the CLI and daemon. To upgrade
from a beta, run `corpus update --channel stable`. Check both versions with
`corpus --version` and `corpus status`.

## Open Source

This repository contains the importers, corpus definitions, and documentation
used to prepare Library collections. Explore how each collection is assembled,
report issues, or contribute improvements to source coverage, data quality,
and documentation.

[Explore the Library](https://runcorpus.com/library) ·
[Install Corpus](https://runcorpus.com/install)
