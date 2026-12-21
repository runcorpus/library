# Building Hello, World!

## Ingest

Use the [Corpus 1.0.0-beta.2](https://github.com/runcorpus/corpus/releases/tag/v1.0.0-beta.2)
CLI and daemon. From the repository root, run the following with Bun 1.4.5
or newer.

```sh
cd _/helloworld
bun run build
```

The [build script](package.json) runs `corpus build -t _/helloworld:latest`.
You can also run that command directly without Bun. The build reads local
files only. It needs no package installation, network access, or language
runtimes and never executes the programs.

Each successful build points the local `_/helloworld:latest` tag at a fresh
snapshot. Rebuilding the whole small collection picks up edits and drops
deleted pages. To try the recipe without moving a tag, run `corpus build`
and use the returned snapshot hash in place of the tag.

### Verify the result

```sh
corpus search _/helloworld:latest -q "fmt.Println" -k 1
corpus get-body _/helloworld:latest https://go.dev/doc/tutorial/getting-started
```

Expect **Hello World in Go**, followed by the Markdown from
[pages/go.md](pages/go.md) below its frontmatter. The code calls
`fmt.Println("Hello, World!")`. Running the example itself requires Go.

## Source / Dataset

[pages/](pages/) contains one original example for each of 100 programming
languages. The [Corpusfile](Corpusfile) reads `pages/*.md` in filename order.
Each file starts with YAML frontmatter. The rest is the Markdown body.

| Input | Role in the snapshot |
| --- | --- |
| `url` | Unique document identity and a link to a language or tool reference |
| `title`, `description` | Searchable metadata returned with each match |
| Markdown body | Searchable code and run instructions, retrievable with `get-body` |

The recipe uses `LEXICAL` to select searchable fields. `META store=true`
and `BODY store=true` retain the metadata and Markdown for retrieval.

## Adapt this example

1. Copy this directory to `<org>/<name>/`. Change the package name and every
   corpus reference in [package.json](package.json), including the push target.
2. Replace the pages with your own Markdown. Use [pages/python.md](pages/python.md)
   as a starting point. Give each document a distinct, stable URL.
3. Update the labels in [Corpusfile](Corpusfile). If you change the metadata
   fields, update `LEXICAL` too. Review [.gitattributes](.gitattributes) if
   you want page changes visible by default in GitHub diffs.
4. Build locally, verify a search and a stored body, then document those
   examples in your README. Replace the [QA cases](evals/corpusqa/) or
   omit the suite and its `evals` script.

## Optional commands

- [CorpusQA](evals/corpusqa/README.md) checks answers to questions about
  the examples. It uses a separate runner.
- `bun run push` publishes the local snapshot to the V1 registry. Check the
  target in [package.json](package.json) and confirm your registry login with
  `corpus auth status`. Beta.2 manages the registry README separately from the
  snapshot.
