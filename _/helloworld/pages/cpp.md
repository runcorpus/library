---
url: "https://isocpp.org/"
title: "Hello World in C++"
description: "C++ inserts a string into the standard output stream std::cout using the left shift operator."
---

```cpp
#include <iostream>

int main() {
    std::cout << "Hello, World!\n";
}
```

Compile with `c++ hello.cpp -o hello` and run `./hello`. Here `<<` means stream insertion.
