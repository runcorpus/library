---
name: corpus-card
description: Generate, verify and show a six-section Corpus Card in the final chat reply after every Library collection build or refresh, including build-only work and deferred publication. Use for pre-publication reviews and blocked handoffs too.
---

# Corpus Card

Use this skill automatically after each collection build or refresh, before
publishing a collection, and on request for a readiness review.

## Generate the card

After validation and before pushing or cleaning up, run the generator for
each collection from the repository root on the build host. Keep the build
daemon running so the generator can inspect the snapshot and sample records.

```sh
bun run check:collection <org/name> --card
```

Optional flags:

- `--tag <ref>` — inspect a specific local tag or snapshot SHA-256 instead of
  `<org/name>:latest`.
- `--records <sample.ndjson>` — audit and sample emitted `STREAM` records when
  no local snapshot is built yet.
- `--json` — emit structured JSON for scripting.

The command checks `Corpusfile`, `README.md`, `STREAM` layout (following
relative imports), `.github/workflows/*.yml`, `package.json`, `evals/*/suite.yaml`,
leftover pilot/cache artifacts, and (when the local `corpus` daemon is running)
the local snapshot manifest and live sample records via `corpus list` and
`corpus scan`.

## Complete and verify the 6 sections

Start from the CLI output and fill in the few items that require build context
or judgment before presenting the card:

1. **Identity & Discovery** — Confirm `LABEL name`, `description`, discovery
   labels (`region`, `language`, `attribution`), `META`/`BODY`/`LEXICAL`, and
   the opening lines of `README.md`. Fix every `check:collection` error before
   marking the card `READY`.
2. **Scale & Snapshot** — Confirm the local snapshot SHA-256, `total_bytes`,
   `residency`, and `source.*` manifest labels. Explicitly state whether the
   snapshot is **full or partial**, the pinned source release/date, total
   document count, and any meaningful exclusions.
3. **Streaming, Partitioning & Incremental Refresh** — Confirm `INGEST` or
   `STREAM`, stream-through execution, any separate download stage or SQLite
   staging, and the schedule (cron or manual). Verify the importer against
   source documentation and available run evidence. Report each item separately.

   - **Source incremental** — Does the importer fetch only new or changed
     source data? Distinguish what the publisher offers (partitions, change
     feeds, byte ranges) from what the importer actually uses.
   - **Download size per refresh** — Give the typical bytes transferred with
     units, including lookup files. Mark measured or estimated, and give the
     full-download fallback size and trigger if different. Use `unknown` with
     a reason when evidence is missing, or `N/A` for local-only input.
   - **Download resume** — Can an interrupted transfer continue from a byte
     offset? State which files must be downloaded again on retry.
   - **Smallest resumable partition** — Name the smallest completed unit the
     importer can skip after restart, what it must replay, and whether it can
     skip downloading that unit. Say `whole export` if there is no finer
     checkpoint. Verify how stdin `{ sha256, labels }` and `{"op":"flush"}`
     checkpoints are used. Their presence alone does not prove resume support.
   - **Index incremental** — Does the importer apply only additions, changes
     and deletions, or rebuild the index? A full download followed by a diff
     means source incremental **No** and index incremental **Yes**.

   Resolve each `STREAM` warning or document the verified upstream reason.
4. **Sample Records** — Inspect 2–3 real records (from live `corpus scan` or
   sampled `--records` NDJSON) and verify `url`, `meta.title`, and
   `meta.description` against their upstream source: clean plain text, <= 255
   code points, no repeated title/description, no leaked markup or tracking
   params.
5. **Verification & Evals** — Report `typecheck`, collection unit tests (if
   present), and discovered `evals/*/suite.yaml` case count plus latest saved
   `evals-summary.json` accuracy/errors.
6. **Hygiene** — Remove any flagged `Pilot.Corpusfile`, `pilot*.ts`, `.sqlite`,
   `.zip`, `.gz`, `.tmp`, or `.cache` files inside the collection directory and
   confirm temporary `.scratch/` stores and test daemons are cleaned up.

## Handoff format

Include the complete six-section Markdown card for each collection inline in
the final chat reply, even for build-only work, refreshes or deferred
publication. Update hygiene after cleanup. On a blocked handoff, use the
available evidence even if the generator could not run. Keep all six sections,
mark unknown fields `unverified` and explain what prevented verification.

Report publication status separately from the top-line readiness verdict.
Before reporting a collection as published, verify that the registry tag
resolves to the reviewed snapshot and link that tag. Otherwise state whether
publication was deferred, skipped, blocked or unverified.

Check the generated verdict against the build evidence before reporting it.

- **READY** — 0 validation errors, 0 unresolved warnings, clean hygiene, and
  verified full-scope snapshot ready to push.
- **READY (with warnings)** — 0 validation errors, but list each remaining
  warning or hygiene item and why it is acceptable or pending cleanup.
- **BLOCKED** — 1 or more validation errors, missing required build/README
  fields, or a missing or unverified snapshot. List the exact blockers to fix
  before publishing.
