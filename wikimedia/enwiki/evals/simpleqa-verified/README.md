# SimpleQA Verified

Eve runs the 1,000 [SimpleQA Verified cases](suite.yaml) in upstream order against
an explicitly selected corpus snapshot. Use `bun run evals simpleqa-verified` from the
English Wikipedia package for `wikimedia/enwiki:latest`. The shared defaults
provide the system instructions; no `agent.ts` is needed for this suite. The
runner supplies the agent and runs each
question in a fresh session. The agent passes the corpus reference from the
turn context to the generated `corpus_search` tool, which returns up to ten
results with a URL, title, and description each.
With `meta: true`, each result also includes its other metadata under `meta`.
Eve supplies page fetching, shell and file tools, and delegation. The prompt
directs the agent to discover sources with `corpus_search`. Eve's `web_search`
is disabled.
The answer model uses Vercel AI Gateway by default or a local Ollama model with
`AGENT_PROVIDER=ollama`. The runner uses the shared Jev model
(`typesafe-ai/jev`) and accuracy rubric from the shared judge in
`@corpusd/evals`, then sends the question, reference answer, and reply through
Eve's `t.judge`.

Accuracy is `passed / totalEvals` in Eve's summary. Jev returns a structured
choice. Only A (correct) passes. B (incorrect) and C (not attempted) score zero.
The `judge.choice.accuracy` assertion records the selected choice. The
compact report counts cases with execution or assertion errors. This suite
measures corpus-assisted answers with Jev. The upstream benchmark measures
model recall without tools. The [original SimpleQA suite](../simpleqa/README.md)
has its own case list and results.

## Provenance

The case bank comes from Google DeepMind and Google Research's
[SimpleQA Verified CSV](https://huggingface.co/datasets/google/simpleqa-verified/blob/0dc97e0d28d8233463e005cdc4475cc2a13ba2dc/simpleqa_verified.csv).
The CSV has SHA-256
`b5db21155444763543fe31b67e7cf28ce2bb225742a5b889421c5f182e2f92f5`.
The conversion maps `problem` to `question` and stores the comma-separated
source references as a list. Each row retains its `original_index` and
upstream metadata. [suite.yaml](suite.yaml) has SHA-256
`c02078474e11dbf90c4473db0178f358ab2030d5f276546491cc28234396323b`.

The Jev rubric condenses the grading rules from
[openai/simple-evals](https://github.com/openai/simple-evals)
at commit `5e623c2b400af62a1278e23595f95b0853d7fe8a`.

- The complete upstream [simpleqa_eval.py](https://raw.githubusercontent.com/openai/simple-evals/5e623c2b400af62a1278e23595f95b0853d7fe8a/simpleqa_eval.py)
  has SHA-256
  `d61a8f97132b29f6fe5d264dd9d619407ea14421525827fabd4cc21162e35c29`.
- The shared judge in `@corpusd/evals` defines the three Jev choices and their
  criteria. Eve sends the question, reference, and answer as structured data.
  The original upstream `GRADER_TEMPLATE.strip()` has UTF-8 SHA-256
  `063c04ea798f91c4706c050b66a721afc77a458b12d8f0d72286d4b0eee8a3ee`.
- [LICENSE](LICENSE) contains the [upstream MIT notice](https://raw.githubusercontent.com/openai/simple-evals/5e623c2b400af62a1278e23595f95b0853d7fe8a/LICENSE)
  with SHA-256 `d831db55645e47ca8e491c5a0e37f1ee744d7b10bf5aa8d50146c795ac0176c0`.
