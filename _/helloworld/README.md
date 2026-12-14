# Hello, World!

Explore how different programming languages say `Hello, World!`. Each example
includes a short program and instructions for running it.

Once [Hello, World! is built locally](BUILD.md), search by language, syntax,
or output function. For example, find the language that uses `fmt.Println`.

```sh
corpus beta search _/helloworld:latest -q "fmt.Println" -k 1
```

The first result is **Hello World in Go**. Its `title` names the language and
its `description` explains how the greeting works. The `url` links to Go's
tutorial and also identifies the example in your local snapshot.

Pass that exact URL to `get-body` to read the stored Markdown without
visiting the website.

```sh
corpus beta get-body _/helloworld:latest https://go.dev/doc/tutorial/getting-started
```

Try `standard error` to find examples that write to a different output
stream, or `browser console` to find one you can run in developer tools.
