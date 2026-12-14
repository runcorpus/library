---
url: "https://common-lisp.net/"
title: "Hello World in Common Lisp"
description: "Common Lisp's format function takes a destination, a control string and the values to print."
---

```lisp
(format t "~A~%" "Hello, World!")
```

Run `sbcl --script hello.lisp`. The destination `t` selects standard output, `~A` displays the string and `~%` ends the line.
