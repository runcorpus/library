# CorpusQA for Hello, World!

The [ten questions](suite.yaml) ask which language and output operation or
entry point match a set of clues. For example, one case asks about a text
processor that can print before reading any input records. The
[AWK example](../../pages/awk.md) shows how its `BEGIN` action does that.

The cases were selected from language references before testing retrieval.
Each case includes the expected answer, the corresponding document URL,
and the source of the question. The ordered suite has SHA-256
`2361f67dce938fe065a404523142a67652a0fb4bc46411d508cd1e9f3ec2fe08`.

## List the cases

Make sure Bun, Node.js, and the `corpusevals` executable from
`@corpusd/evals` are on your `PATH`. From `_/helloworld/`, list the cases
without starting a daemon or calling a model.

```sh
bun run evals --list
```

## Score a local snapshot

Run `bun run build` in `_/helloworld/` first. The default runner sends
questions, source material, and answers to paid hosted models for answering
and grading. Obtain approval before sending that data. The default judge
still runs remotely when the answer model runs locally.

With the daemon running, use `bun run evals` to score `_/helloworld:latest`.
To select a saved snapshot instead, run
`corpusevals corpusqa --sha256 <snapshot-hash>`. Reports and traces stay
under this suite's ignored `.evals/` directory.
