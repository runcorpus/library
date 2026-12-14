---
url: "https://tutorial.ponylang.io/getting-started/how-it-works.html"
title: "Hello World in Pony"
description: "Pony starts a Main actor and passes an environment object to its create constructor."
---

```pony
actor Main
  new create(env: Env) =>
    env.out.print("Hello, World!")
```

Place `main.pony` in a directory named `hello`. In that directory run `ponyc` followed by `./hello`. The environment provides the output stream.
