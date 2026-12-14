---
url: "https://en.cppreference.com/w/c/io/puts.html"
title: "Hello World in C"
description: "C calls the standard I/O library function puts from the main entry point."
---

```c
#include <stdio.h>

int main(void) {
    puts("Hello, World!");
    return 0;
}
```

Compile with `cc hello.c -o hello` and run `./hello`. The header declares `puts`, which adds a newline.
