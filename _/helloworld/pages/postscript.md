---
url: "https://www.ghostscript.com/"
title: "Hello World in PostScript"
description: "PostScript pushes a parenthesized string onto the operand stack and consumes it with print."
---

```postscript
(Hello, World!\n) print
flush
```

Run `gs -q -dNODISPLAY -dBATCH hello.ps` with Ghostscript. The greeting goes to the interpreter output without drawing a page.
