# Building News

## Ingest

Each deduplicated feed item inside a rolling time window becomes one document
identified by its canonical article URL (with tracking parameters and URL
fragments stripped). For example, the producer can emit this document.

```json
{
  "url": "https://example.com/article",
  "meta": {
    "title": "Headline",
    "description": "Lead summary from the feed",
    "date": "2026-11-24T12:00:00.000Z",
    "updated_at": "2026-11-24T13:00:00.000Z",
    "first_seen_at": "2026-11-24T12:05:00.000Z",
    "source": "Associated Press",
    "publisher": "Syndicated Wire",
    "category": "general",
    "authors": ["Jane Doe"]
  },
  "body": {
    "filetype": "txt",
    "data_type": "text/plain",
    "data": "Full article content\nCaption\nEconomy, Markets"
  }
}
```

`url` is the stable document identity. `description` falls back to content when
summary is absent, filters out non-abstract link boilerplate, and is truncated to
at most 500 characters on a word boundary when present. `description`, `date`,
`updated_at`, `publisher`, and `authors` are omitted when absent. The transient
`text/plain` body keeps full feed content, captions, and feed tags when they
provide additional source text. If a description is truncated, the body keeps
the complete original summary. Headline, description, authors, and source
attribution are indexed from metadata. The body is omitted when no additional
source text remains.

## Source / Dataset

The dataset is polled from the configured public RSS, Atom, and Google News
Sitemap feeds in `feeds.yaml` (loaded and validated by `feed/index.ts`) using
conditional GET (`ETag` and `If-Modified-Since`) and per-feed exponential
backoff.

`feed/poll.ts` persists fetched items in a per-feed UTC day-bucketed JSONL
store under `_/news/feed/` (overridable with `NEWS_STORE_DIR`). It writes
`_/news/feed/<feedId>/YYYY-MM-DD.jsonl` and `_/news/feed/<feedId>/state.json`,
preserving the earliest `firstSeenAt` and merging non-empty metadata fields
across overlapping feeds per canonical URL.

### Build and resume

Run `bun run build` in `_/news` with a V1 CLI and daemon supporting STREAM
stdin and content hashing. [build.ts](build.ts) polls once, fixes one UTC
reference time for all windows and runs the [Corpusfile](Corpusfile) with
`corpus beta build --resume -t _/news:<tag>` for each window. Each tag has
its own checkpoint. The CLI tags the weekly snapshot as `_/news:latest`.

| Tag | Window |
| --- | --- |
| `today` | Last 24 hours |
| `thisweek`, `latest` | Last 7 days |
| `thismonth` | Last 30 days (720 hours) |

Use `--tag today`, `--tag thisweek` or `--tag thismonth` to build one window.
For example, `bun run build --tag thismonth` updates only the rolling 30-day
snapshot and leaves `latest` unchanged. For a repeatable run, use
`--no-poll --store <directory> --now <ISO-timestamp>`. A missing
local tag starts empty. To resume a published window on a fresh machine,
first restore its feed history and run `corpus beta add _/news:<tag>`.

[stream.ts](stream.ts) reads the prior labels from stdin. It reconstructs
the previous window at `source.as_of` and verifies the sorted canonical URL
set against `source.urls_sha256`. If edits to the store changed membership,
it retries with the archived feed-store Git commit in `source.commit` when
available. A mismatch or an empty current window stops the build.

Membership includes both time boundaries, using publication time or the
first observation when publication time is absent. Future articles and
items first seen after the reference time are excluded. Each window
deduplicates its own URLs before comparing membership.

The producer emits deletes for prior URLs absent from the current window,
then the new checkpoint labels, then all current documents in URL order.
A checkpoint during deletion still covers the old URLs. A checkpoint
during ingestion covers all possible inserts. Retrying can replay deletes
and documents safely. The daemon skips unchanged content. No corpus scan
or separate URL inventory is required.

### Publishing

Seed all three V1 windows from the complete feed store using `bun run build` and
`bun run push` before enabling CI. For reproducible seeding, set
`NEWS_STORE_COMMIT` to the full Git SHA of the restored `library/_/news`
data branch and build with `--no-poll` against those exact files.

The [hourly workflow](../../.github/workflows/news.yml) publishes only
from `main`. Set the repository Actions variable `NEWS_BETA_VERSION` to
a compatible release to enable scheduled runs. Manual runs default to
the latest release. Publishing requires GitHub OIDC access to `_/news`.

CI restores the feed branch and adds the three published windows before
polling. It saves the updated feed store first, passes its commit to each
build, then pushes `today`, `thisweek`, `thismonth` and `latest`. If an add
or build fails, CI skips corpus publication. Keep earlier data commits
available so a failed publication can be retried.
