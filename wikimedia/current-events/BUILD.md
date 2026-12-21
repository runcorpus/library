# Building Wikimedia Current Events

## Ingest

Each external-link bullet from English Wikipedia's `Portal:Current events`
daily archive pages becomes one document identified by the
canonical URL of its primary external news citation (with tracking query
parameters, fragments, and trailing slashes stripped). A typical document looks like this.

```json
{
  "url": "https://www.reuters.com/world/africa/example-story-2026-11-25/",
  "meta": {
    "title": "Herder–farmer conflicts in Nigeria",
    "description": "Thirty people are killed and homes are burned by gunmen in Niger State, Nigeria.",
    "date": "2026-11-26",
    "updated_at": "2026-11-26T22:14:00.000Z",
    "category": "Armed conflicts and attacks",
    "topics": ["Herder–farmer conflicts in Nigeria"],
    "sources": ["Reuters"],
    "wikipedia_path": "/wiki/Portal:Current_events/2026_November_26"
  }
}
```

`url` is the stable document identity. `title` uses the most specific parent
topic when available (falling back to the lead sentence for top-level bullets).
`description` is truncated to at most 500 characters on a word boundary and
omitted when identical to `title`. `updated_at`, `topics`, and `sources` are
omitted when empty. The cleaned summary and its topic, category, and source
descriptors are indexed from metadata. When the summary description is
truncated, the body preserves the complete original summary in a temporary
`txt` / `text/plain` body. Otherwise the metadata already contains the summary.

## Source / Dataset

[English Wikipedia's Current Events portal](https://en.wikipedia.org/wiki/Portal:Current_events)
supplies the daily summaries. The importer follows
[allpages](https://www.mediawiki.org/wiki/API:Allpages) continuation in the
Portal namespace and selects real calendar dates through today in UTC.
Discovery covers the full available archive, including dates without
qualifying external citations. There is no age cutoff.

The listing supplies each page's latest revision ID. The importer sorts days
oldest first, requests missing [revisions](https://www.mediawiki.org/wiki/API:Revisions)
by ID in groups of up to 50, and atomically saves parsed citations by date
and revision. Already saved revisions are reused after a network failure.
A page absent from the complete listing must also be missing in an explicit
lookup before its citations can be removed.

## Build and resume

Run `bun run build` here with the V1 CLI and daemon. It runs
`corpus build --resume -t wikimedia/current-events:latest`.
Use `bun run build --dry-run` to prepare the source cache and count unique
documents without writing to the daemon. Use `WIKIMEDIA_STORE_DIR` to override
the ignored `.archive/` cache. Set `WIKIMEDIA_ARCHIVE` to the inventory digest
from a dry run to replay those exact revisions instead of discovering updates.

[stream.ts](stream.ts) reads the build context from stdin. The first run emits
documents in first-citation date order. On subsequent runs it compares the
saved and new inventories. Only URLs on changed, new or removed days need
reconciliation. Each affected URL is merged across all its current days.
A citation disappears only when no remaining day uses it as a primary URL.
Changes reuse the same URL and the daemon skips unchanged content.

The labels `source.archive` and `source.pending` identify the completed and
in-progress inventories by SHA-256. The producer emits deletes first, then
checkpoints `source.cursor` at a day boundary after at least 1,000 documents.
An interrupted build finishes its pinned inventory on resume. Uncheckpointed
operations can replay. The next build discovers any intervening edits.
Keep the cache with the checkpoint. Missing inventory files stop the build.

## Publishing

The separate `library/wikimedia/current-events` Git branch stores parsed
revisions and inventories. To seed it, build locally, run `bun run push:archive`
and then `bun run push`. The first command creates a parentless data commit.
Later updates retain the previous and next inventories so a failed registry
push can be retried. Neither command changes the code checkout's branch.

On a fresh machine, restore the data branch into `.archive/` and run
`corpus add wikimedia/current-events:latest` before resuming.
The [workflow](../../.github/workflows/wikimedia_current-events.yml) does this
on `main`, then builds, saves the inventory and pushes only `latest`.
A failed restore, add, build or inventory push stops publication.
The workflow pins Corpus 1.0.0-beta.2. After seeding the archive and configuring
GitHub OIDC publishing access, set the Actions variable
`WIKIMEDIA_SCHEDULE_ENABLED` to `true` to enable the two-hour schedule.
