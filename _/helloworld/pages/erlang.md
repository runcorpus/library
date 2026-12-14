---
url: "https://www.erlang.org/"
title: "Hello World in Erlang"
description: "An Erlang escript receives command-line arguments in main and uses io:format for output."
---

```erlang
#!/usr/bin/env escript
main(_Args) ->
    io:format("Hello, World!~n").
```

Run `escript hello.escript`. The `~n` control sequence adds a newline and the period ends the function.
