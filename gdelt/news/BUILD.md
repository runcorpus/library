# Building GDELT News

## Ingest

Each deduplicated web-article row (`SourceCollectionIdentifier = 1`) with a
non-empty `<PAGE_TITLE>` in the trailing 24-hour GKG window becomes one document
identified by its canonical article URL. A stream record looks like this.

```json
{
  "url": "https://timesofmalta.com/article/example",
  "meta": {
    "title": "Two accused of stealing car batteries from eCabs garage",
    "date": "2026-11-27T13:17:00.000Z",
    "source": "timesofmalta.com",
    "authors": ["Clara Farrugia"]
  },
  "body": {
    "filetype": "txt",
    "data_type": "text/plain",
    "data": "Marion Camilleri, Clive Aquilina\nOffice Of The Attorney General\nMarsascala, Malta\nhealth promotion and disease prevention, public health"
  }
}
```

`url` is the stable document identity. `meta` retains only `title`, `date`
(`<PAGE_PRECISEPUBTIMESTAMP>` when present and plausible, else GDELT `DATE`),
`source`, and optional `authors`. `body` indexes extracted `V2Persons`,
`V2Organizations`, `V2Locations`, and cleaned `V2Themes` without storing
`Quotations`. Authors and source are indexed from metadata, without copying
them into the body. The body is omitted when no extracted entities remain.

## Source / Dataset

`gdelt.ts` reads `http://data.gdeltproject.org/gdeltv2/lastupdate.txt` to locate
the latest 15-minute `.gkg.csv.zip` slice and steps backward in 15-minute
increments across 96 slices (24 hours), fetching and unzipping archives
concurrently with `unzipSingleFile()` and deduplicating across slices by
canonical URL via `mergeGdeltItems()`.

## Local trial

Use a CLI and daemon that support `corpus beta build`. Run these commands from
`gdelt/news`.

```sh
bun run build --dry-run --slices 4
bun run build
```

The preview fetches one hour without writing to the daemon. The build runs
`corpus beta build --resume -t gdelt/news:today` for all 96 slices. Set
`GDELT_END=YYYYMMDDhhmmss` to pin the inclusive last slice to a UTC quarter
hour. A repeat at the same timestamp emits nothing.

`stream.ts` reads the saved labels from stdin. It compares the prior window
ending at `source.cursor` with the new window, then merges occurrences of
affected URLs oldest first. A URL is deleted only when its last occurrence
leaves the window. Before emitting changes the stream pins `source.pending`
so a retry can finish the same window. The final label advances the cursor
and clears the pending state.

Normalized slices are cached in `.slices/` or `GDELT_STORE_DIR`. A cold
resume fetches missing slices from both windows. An unavailable or empty
slice, a changed window checksum, or a backwards cursor stops the build
before it emits changes. Successful advances retain the previous window for
recovery. Only `bun run push` publishes the trial, under `gdelt/news:today`.
