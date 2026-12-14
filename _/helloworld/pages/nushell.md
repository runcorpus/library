---
url: "https://www.nushell.sh/"
title: "Hello World in Nushell"
description: "Nushell combines an immutable binding with the print command in a shell script."
---

```nu
let greeting = 'Hello, World!'
print $greeting
```

Save as `hello.nu` and run `nu hello.nu`. The dollar sign accesses the value bound by `let`.
