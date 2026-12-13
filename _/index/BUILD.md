# Building Corpus Index

## Ingest

Each published corpus becomes one catalog document. `_/index` excludes itself.
Illustrative shape:

```json
{
  "url": "https://library.runcorpus.com/<org>/<name>",
  "meta": {
    "title": "Display name",
    "description": "Short description",
    "corpus": "<org>/<name>",
    "region": "SG",
    "language": "en"
  },
  "body": {
    "media_type": "text/markdown",
    "data": "...published README..."
  }
}
```

`url` is the stable document identity; `meta.corpus` is the reference used to add
the collection. `region` and `language` are omitted when absent or empty.

The body contains the published README when it has content; otherwise it is
omitted. The identifier and description remain in metadata and are indexed
there, so the importer does not synthesize a duplicate body.

### Corpusfile build (V1)

Run `bun run build:beta` in `_/index` with a CLI and running daemon that
support V1 content hashing and STREAM context on stdin. Each invocation
runs the [Corpusfile](Corpusfile)
with `corpus beta build --resume -t _/index:latest` and visits up to 10,000
entries. A smaller catalog takes one run per pass when starting at the beginning.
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

`stream.ts` loads and validates the selected batch before emitting NDJSON
documents to stdout. It adapts the catalog loader's V0 README body to the V1
shape; a document with a README has:

```json
{
  "url": "https://library.runcorpus.com/<org>/<name>",
  "meta": {
    "title": "Display name",
    "description": "Short description",
    "corpus": "<org>/<name>"
  },
  "body": {
    "filetype": "md",
    "data_type": "text/markdown",
    "data": "...published README..."
  }
}
```

Documents without a README omit `body`. Source requests and document metadata
are shared with the V0 build; the producer does not call the daemon itself.

### CI publishing (V1)

The [V1 workflow](../../.github/workflows/index_beta.yml) typechecks and tests
index changes on pull requests. Only runs on `main` can publish. The
[V0 schedule](../../.github/workflows/index.yml), `bun run build` and
`bun run push` remain separate.

Publishing requires a publicly readable V1 registry, a GitHub OIDC publishing
grant for this workflow and `_/index`, and a Corpus release supporting STREAM
stdin, `beta add`, `beta build --resume` and `beta push`. A manual run uses
the latest release by default. Set the repository Actions variable
`INDEX_BETA_VERSION` to a compatible release to pin the version for manual
runs and enable publishing every four hours.

Publish an initial V1 snapshot as `_/index:latest` once before enabling CI.
Each run restores the published cursor, builds one batch and pushes the result.

```sh
corpus beta add _/index:latest
corpus beta build --resume -t _/index:latest
corpus beta push _/index:latest
```

If `add` fails for any reason, including a missing tag, CI skips both the build
and the push.

## Source / Dataset

The dataset is the [public Corpus Library catalog](https://library.runcorpus.com/):
published corpus identifiers, names, descriptions, coverage labels, and READMEs.
Each record describes a collection so a search can identify which corpus to use.

Fetch the catalog and tag lists over HTTP in pages of up to 100, following the
pagination cursor as needed. Process corpus sequentially. For each corpus,
select `latest` or the sole available tag, then fetch its metadata, selected
snapshot manifest, and README in parallel.

The V0 workflow loads the entire catalog, sends the documents to the local
daemon, closes the writer, tags the
snapshot as `_/index:latest`, and publishes it with the package's push script.
