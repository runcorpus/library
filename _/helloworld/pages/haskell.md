---
url: "https://www.haskell.org/"
title: "Hello World in Haskell"
description: "In Haskell, a pure functional language, main is an IO action that uses putStrLn."
---

```haskell
main :: IO ()
main = putStrLn "Hello, World!"
```

Run `runghc Hello.hs`. The type signature says that the action performs I/O and returns the unit value.
