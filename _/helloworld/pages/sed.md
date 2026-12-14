---
url: "https://www.gnu.org/software/sed/"
title: "Hello World in sed"
description: "A sed substitution replaces a whole input line with the greeting."
---

```sed
s/.*/Hello, World!/
```

Save as `hello.sed` and run `printf 'x\n' | sed -f hello.sed`. The stream editor prints the modified line automatically.
