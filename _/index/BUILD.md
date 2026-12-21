# Building Corpus Index

## Ingest

Each published corpus becomes one catalog document. `_/index` excludes itself.
For example, a document with a README looks like this.

```json
{
  "url": "https://library.runcorpus.com/v1/<org>/<name>",
  "meta": {
    "title": "Display name",
    "description": "Short description",
    "corpus": "<org>/<name>",
    "region": "SG",
    "language": "en"
  },
  "body": {
    "filetype": "md",
    "data_type": "text/markdown",
    "data": "...published README..."
  }
}
```

`url` is the stable document identity. `meta.corpus` is the reference used to add
the collection. `region` and `language` are omitted when absent or empty.

The body contains the published README when it has content. Otherwise the
producer omits the body. The identifier and description remain in metadata.

### Corpusfile build (V1)

Run `bun run build` in `_/index` with a CLI and running daemon that
support V1 content hashing and STREAM context on stdin. Each invocation
runs the [Corpusfile](Corpusfile)
with `corpus build --resume -t _/index:latest` and visits up to 10,000
entries. The local shortcut `bun run build:beta` runs the same command.
The first run starts empty if the local tag is missing. In that case, the
index is partial until the first pass finishes.

At startup, the CLI writes one JSON line containing `{ build_id, sha256, labels, config }`
to the producer's stdin and closes it. `stream.ts` reads `labels["source.cursor"]`
and requests IDs strictly after that ID, excluding `_/index`. A missing or empty
cursor starts at the beginning. It looks ahead to detect the
end without fetching extra READMEs. After emitting the batch it saves the
last visited ID as a label, or an empty string at the end. The next run
then starts at the beginning. If all IDs after a saved cursor disappeared,
the same run restarts from the beginning. Stderr reports the starting cursor,
visited IDs and next cursor.

The daemon skips unchanged documents. Moving the cursor still changes the
snapshot digest. New IDs before the cursor are picked up on the next pass.
Removed or renamed entries persist until explicitly deleted or rebuilt from
empty. No deletion is inferred from a partial batch.

The recipe stores metadata, indexes all metadata values and README text,
and discards bodies after indexing. README-only changes still update the
document because the daemon hashes its body before discarding it.

### CI publishing (V1)

The [index workflow](../../.github/workflows/index.yml) typechecks and tests
index changes on pull requests. Only runs on `main` can publish.

The workflow pins Corpus 1.0.0-beta.2. Publishing requires a publicly
readable V1 registry and a GitHub OIDC grant for this workflow and `_/index`.
After seeding the index, set the repository Actions variable
`INDEX_SCHEDULE_ENABLED` to `true` to enable publishing every four hours.

Use `bun run push` to publish the initial V1 snapshot as `_/index:latest`
once before enabling CI.
Each run restores the published cursor, builds one batch and pushes the result.

```sh
corpus add _/index:latest
corpus build --resume -t _/index:latest
corpus push _/index:latest
```

If `add` fails for any reason, including a missing tag, CI skips both the build
and the push.

## Source / Dataset

The [public V1 catalog](https://library.runcorpus.com/v1/) supplies
published corpus identifiers, names, descriptions, coverage labels and READMEs.

Fetch the catalog and tag lists over HTTP in pages of up to 100, following the
pagination cursor as needed. Process collections sequentially. For each corpus,
select `latest` or the sole available tag. Fetch the metadata, tag pointer
and README in parallel. Resolve the tag's digest to the immutable manifest
and verify its SHA-256 before reading the labels.

`stream.ts` validates the selected batch before emitting NDJSON documents
to stdout, followed by the cursor label.
