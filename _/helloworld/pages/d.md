---
url: "https://dlang.org/"
title: "Hello World in D"
description: "D imports writeln from std.stdio to print a string followed by a newline."
---

```d
import std.stdio : writeln;

void main() {
    writeln("Hello, World!");
}
```

Run `dmd -run hello.d`. The colon in the import selects just the name this example needs.
