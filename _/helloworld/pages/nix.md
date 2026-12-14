---
url: "https://nix.dev/"
title: "Hello World in Nix"
description: "A Nix expression evaluates a local binding to a string that the command line can display."
---

```nix
let
  greeting = "Hello, World!";
in greeting
```

Save as `hello.nix`. With the Nix command interface enabled, run `nix eval --raw --file hello.nix`. Raw output omits the surrounding quotes.
