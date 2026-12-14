---
url: "https://forth-standard.org/"
title: "Hello World in Forth"
description: "Forth defines a new word that prints a string and moves to the next line."
---

```forth
: greet ." Hello, World!" cr ;
greet
```

Run `gforth hello.fs -e bye`. The colon begins a definition and the semicolon finishes it. The last line calls the new word.
