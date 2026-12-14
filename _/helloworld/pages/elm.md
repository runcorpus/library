---
url: "https://elm-lang.org/"
title: "Hello World in Elm"
description: "Elm renders a text node on a web page using the Html module."
---

```elm
module Main exposing (main)

import Html

main =
    Html.text "Hello, World!"
```

Inside an Elm project, save as `src/Main.elm` and run `elm make src/Main.elm`. Open the resulting `index.html` in a browser.
