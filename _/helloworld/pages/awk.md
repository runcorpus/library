---
url: "https://www.gnu.org/software/gawk/manual/html_node/Using-BEGIN_002fEND.html"
title: "Hello World in AWK"
description: "AWK runs a BEGIN action before processing any input records."
---

```awk
BEGIN { print "Hello, World!" }
```

Run `awk -f hello.awk`. This program has only a `BEGIN` block, so it needs no input file.
