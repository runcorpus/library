# Hello, World!

Hello, World! is a small reference corpus for learning how Corpus works and testing search from end to end. Each document shows how to print the same greeting in a different programming language.

The shared greeting makes this a useful test of search relevance. Almost every page contains the same words, so finding a particular program depends on matching details such as its entry point, output function or runtime. The short documents make it easy to inspect a result and see why it matched.

## From Markdown to a searchable corpus

Each [source page](https://github.com/runcorpus/library/tree/main/_/helloworld/pages) is a Markdown file with a title, a short description and a reference URL in its YAML frontmatter. The body contains the program and instructions for running it.

The [Corpusfile](https://github.com/runcorpus/library/blob/main/_/helloworld/Corpusfile) reads these files directly, using each reference URL as a stable document identifier. It indexes the title, description and body, and stores the original Markdown so readers can retrieve the code and instructions together. The build does not compile or run the programs.

## Testing retrieval and answer quality

The [CorpusQA suite](https://github.com/runcorpus/library/blob/main/_/helloworld/evals/corpusqa/suite.yaml) contains ten questions based on programming language documentation. Each describes a language feature and asks for the language and a specific detail about how the program works.

Each question includes an expected answer and a link to the relevant document. These let reviewers distinguish a search that missed the right page from an incorrect answer based on the right page.

The [evaluation guide](https://github.com/runcorpus/library/blob/main/_/helloworld/evals/corpusqa/README.md) explains how to inspect the questions and score a local snapshot.
