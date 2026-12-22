# Building English Wikipedia

## Ingest

Each English Wikipedia article becomes one document identified by its
article URL. This example shows a shortened body.

```json
{
  "url": "https://en.wikipedia.org/wiki/Albedo",
  "meta": {
    "title": "Albedo",
    "description": "Ratio of how much light is reflected back from a body"
  },
  "body": {
    "filetype": "txt",
    "data_type": "text/plain",
    "data": "Albedo is the fraction of sunlight that is diffusely reflected by a body. …"
  }
}
```

Metadata retains the title and the article's explicit `{{Short description}}`.
The importer omits descriptions that are missing, empty, `none` or identical
to the title. The full article text, including the introduction, stays in
the transient body. Both metadata and body are searchable.

## Source / Dataset

Choose a recent [English Wikipedia export](https://dumps.wikimedia.org/other/mediawiki_content_current/enwiki/)
with a published `xml/bzip2/SHA256SUMS` file. A fresh build fetches the file
from Wikimedia. [source.ts](source.ts) verifies each archive in
`.corpus/cache/<date>/` and pins the manifest hash for retries.
[articles.ts](articles.ts) converts main-namespace wikitext to plain text,
skipping redirects and empty articles. See [attribution](README.md#attribution).

## Build and resume

Run from `wikimedia/enwiki` with the V1 CLI, daemon and `bzip2` installed.
The initial build needs tens of gigabytes for archives plus space for the index.

```sh
WIKI_SNAPSHOT=2026-12-01 bun run build  # Initial monthly dump
bun run build                          # Catch up, then repeat hourly
```

The script runs `corpus build --resume -t wikimedia/enwiki:latest`. It
checkpoints between archives and stops after the dump. Repeat the first
command if interrupted. The dump cutoff is midnight UTC on the release date.

Later runs read [RecentChanges](https://www.mediawiki.org/wiki/API:RecentChanges)
and the [move and deletion logs](https://www.mediawiki.org/wiki/API:Logevents)
from `source.updated_through`. The importer deduplicates titles across the
whole window, including both sides of moves. It fetches each title's current
state in its earliest affected hour and removes missing pages, redirects and
empty articles. The cursor tracks changes read. Revisions can be newer.
Runs overlap by one minute and stop two minutes behind Wikipedia's clock.

Each completed hour is checkpointed before the next. If a response is
incomplete or a hidden log entry prevents reconciliation, the build stops
without moving `latest`. Retry with `bun run build`.

To resume on a new machine, restore the published baseline with
`corpus add wikimedia/enwiki:latest`. No dump cache is needed. For an expired
cursor or a snapshot built with an older parser, choose a recent dump and run
`WIKI_SNAPSHOT=YYYY-MM-01 corpus build -t wikimedia/enwiki:latest` without
`--resume` to start fresh.
