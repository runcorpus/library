---
url: "https://odin-lang.org/docs/overview/"
title: "Hello World in Odin"
description: "Odin declares its entry procedure with a double colon and imports core:fmt."
---

```odin
package main

import "core:fmt"

main :: proc() {
    fmt.println("Hello, World!")
}
```

Run `odin run hello.odin -file`. The flag treats this file as the entire package.
