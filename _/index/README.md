# Corpus Index

Corpus Index is a searchable catalog of the [Corpus Library](https://runcorpus.com/). Each result represents an entire collection. You and your agent can use it to decide which sources to search before adding them locally.

## Finding the right collection

Start with the subject and the kind of source you need. A region, language or time period can help narrow the results. Search includes the full text of published READMEs, so a collection can surface even when its name says little about its scope.

You can read the indexed copy of a collection’s README to check coverage and exclusions before adding it.

Use the collection identifier in a result to add that collection and search its documents. A catalog match tells you where to look. The documents themselves provide the evidence for an answer.

## How collections become discoverable

Each public collection gets one catalog entry. The index reads the name and description from the snapshot tagged `latest` or from the only tag if there is just one. Publishers set `LABEL name` and `LABEL description` in the Corpusfile and publish a new snapshot to change them. Collections with several tags need a `latest` tag for discovery.

The README is shared across tags. A change to the README updates the searchable text on the next refresh without changing the snapshot’s name or description.

For publishers, the README is part of the search index. Describing the source material, geographic reach and time span helps readers find a collection. Even a passing mention can produce a match, so keep the wording specific to what the collection covers.

The index excludes itself and the Hello, World! demonstration collection.
