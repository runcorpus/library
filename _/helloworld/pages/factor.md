---
url: "https://docs.factorcode.org/content/article-cookbook-vocabs.html"
title: "Hello World in Factor"
description: "Factor loads the io vocabulary and uses a stack-based print word to write a line."
---

```factor
USE: io
"Hello, World!" print
```

Enter the lines in the Factor listener. The string goes onto the data stack before `print` consumes it.
