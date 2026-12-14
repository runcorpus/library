---
url: "https://jqlang.org/"
title: "Hello World in jq"
description: "A jq filter constructs a JSON string that the command line can emit as raw text."
---

```jq
"Hello, World!"
```

Run `jq -nr -f hello.jq`. The `-n` flag supplies null input and `-r` removes the JSON quotes from the output.
