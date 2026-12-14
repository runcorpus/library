---
url: "https://www.purescript.org/"
title: "Hello World in PureScript"
description: "PureScript represents console logging as a typed Effect action in the Main module."
---

```purescript
module Main where

import Prelude
import Effect (Effect)
import Effect.Console (log)

main :: Effect Unit
main = log "Hello, World!"
```

In a Spago project with the console package installed, replace `src/Main.purs` and run `spago run`. The result type is `Unit`.
